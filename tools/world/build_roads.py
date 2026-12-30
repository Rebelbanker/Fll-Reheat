#!/usr/bin/env python3
"""Cut the country's road network into per-tile files the game turns into real road surfaces.

Input: the Parquet file from fetch_roads.py (Overture Maps transportation segments, ODbL).
For each land tile every road line is clipped to the tile square, simplified to 1 m accuracy and stored as whole numbers
in quarter metres from the tile's west and south edge. Lines that cross a tile edge are cut exactly on the edge, so the two
halves meet without a gap or an overlap.

Per tile file (zlib-compressed):
  u16 line count; then per line: u8 class, u8 flags, u16 point count, point count x (u16 x, u16 y)
  class: 1 trunk, 2 primary, 3 secondary, 4 tertiary, 5 residential, 6 unclassified, 7 service, 8 track
  flags: bit 0 = paved (asphalt, concrete, paving stones), bit 1 = bridge

Usage: python3 tools/world/build_roads.py <roads.parquet> <world_dir>
Writes <world>/rd_cache/<tx>_<ty>.bin and <world>/rd_tiles.json; pack_world.py bundles them into roads.js.
"""
import json
import os
import struct
import sys
import time
import zlib

import duckdb
import numpy as np
import shapely
from pyproj import Transformer
from shapely import STRtree

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import LOCAL, TILE_M, tile_north, tile_west  # noqa: E402

Q = 4.0  # steps per metre
CLASS = {"motorway": 1, "trunk": 1, "primary": 2, "secondary": 3, "tertiary": 4, "residential": 5, "living_street": 5, "unclassified": 6, "service": 7, "track": 8}


def main(src: str, world: str) -> None:
    os.makedirs(f"{world}/rd_cache", exist_ok=True)
    tiles = json.load(open(f"{world}/terrain_tiles.json"))["tiles"].values()
    rows = duckdb.connect().execute(f"SELECT class, surface, flags, wkb FROM read_parquet('{src}')").fetchall()
    print(len(rows), "segments", flush=True)
    geoms = shapely.from_wkb([bytes(r[3]) for r in rows])
    to_local = Transformer.from_crs("EPSG:4326", LOCAL, always_xy=True)
    co = shapely.get_coordinates(geoms)
    x, y = to_local.transform(co[:, 0], co[:, 1])
    geoms = shapely.set_coordinates(geoms, np.stack([x, y], axis=1))
    cls = np.array([CLASS.get(r[0], 6) for r in rows], dtype="uint8")
    paved = np.zeros(len(rows), dtype="uint8")
    for i, r in enumerate(rows):
        s = (r[1] or "").lower()
        if "unpaved" in s or "gravel" in s or "dirt" in s or "ground" in s or "sand" in s:
            paved[i] = 0
        elif "paved" in s or "asphalt" in s or "concrete" in s or "paving" in s:
            paved[i] = 1
        else:
            paved[i] = 0 if r[0] == "track" else 1
    bridge = np.array([1 if "is_bridge" in (r[2] or "") else 0 for r in rows], dtype="uint8")
    tunnel = np.array(["is_tunnel" in (r[2] or "") for r in rows])
    tree = STRtree(geoms)
    t0, kept, total_pts, total_bytes = time.time(), {}, 0, 0
    for n, t in enumerate(tiles):
        tx, ty = t["tx"], t["ty"]
        w, nn = tile_west(tx), tile_north(ty)
        box = shapely.box(w, nn - TILE_M, w + TILE_M, nn)
        out, lines = [], 0
        for i in tree.query(box, predicate="intersects"):
            if tunnel[i]:
                continue
            c = shapely.clip_by_rect(geoms[i], w, nn - TILE_M, w + TILE_M, nn)
            if c.is_empty:
                continue
            parts = list(c.geoms) if hasattr(c, "geoms") else [c]
            for p in parts:
                if p.geom_type != "LineString" or p.length < 2.0:
                    continue
                p = p.simplify(1.0, preserve_topology=False)
                if p.is_empty or len(p.coords) < 2:
                    continue
                pts = np.array(p.coords)
                px = np.clip(np.round((pts[:, 0] - w) * Q), 0, 65535).astype("<u2")
                py = np.clip(np.round((pts[:, 1] - (nn - TILE_M)) * Q), 0, 65535).astype("<u2")
                out.append(struct.pack("<BBH", int(cls[i]), int(paved[i]) | (int(bridge[i]) << 1), len(pts)) + np.stack([px, py], axis=1).tobytes())
                lines += 1
                total_pts += len(pts)
        if not lines:
            continue
        blob = zlib.compress(struct.pack("<H", lines) + b"".join(out), 9)
        open(f"{world}/rd_cache/{tx}_{ty}.bin", "wb").write(blob)
        kept[f"{tx}_{ty}"] = {"tx": tx, "ty": ty, "bytes": len(blob), "lines": lines}
        total_bytes += len(blob)
        if (n + 1) % 100 == 0:
            print(f"{n + 1} tiles, {len(kept)} with roads, {total_bytes / 1e6:.1f} MB, {time.time() - t0:.0f}s", flush=True)
    json.dump({"tiles": kept, "quant": Q}, open(f"{world}/rd_tiles.json", "w"))
    print(f"done: {len(kept)} tiles with roads, {sum(v['lines'] for v in kept.values())} lines, {total_pts} points, {total_bytes / 1e6:.1f} MB, {time.time() - t0:.0f}s")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
