#!/usr/bin/env python3
"""Extract simplified 2D map coastlines and bounds from `<world>/coarse.js` into `<world>/map_vectors.js`.

Usage:
  SF2_THEATER_JSON=packs/oslo-1986/theater.json python3 tools/world/build_coastline.py <world_dir>
"""
import json
import os
import sys
import zlib

import numpy as np
from rasterio.features import shapes
from rasterio.transform import from_origin
from shapely.geometry import shape

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import (  # noqa: E402
    COARSE_CELLS,
    COARSE_M,
    H_OFFSET,
    H_STEP,
    NX,
    NY,
    ORIGIN_LAT,
    ORIGIN_LON,
    TILE_M,
    X0,
    Y1,
    read_blob,
    to_latlon,
    write_blob,
)


def _unpack_coarse(world: str) -> np.ndarray:
    rows = NY * COARSE_CELLS + 1
    cols = NX * COARSE_CELLS + 1
    blob = read_blob(f"{world}/coarse.js")
    d = np.frombuffer(zlib.decompress(blob), dtype="<u2").reshape(rows, cols).astype("uint32")
    q = np.cumsum(d, axis=1, dtype="uint64") & 0xFFFF
    return q.astype("float64") * H_STEP - H_OFFSET


def _simplify_ring(coords: list[tuple[float, float]], back, tol_m: float = 350.0) -> list[list[float]]:
    from shapely.geometry import LineString

    line = LineString(coords)
    if line.length < 1500.0:
        return []
    simp = line.simplify(tol_m, preserve_topology=True)
    pts = list(simp.coords)
    if len(pts) < 4:
        return []
    xs = np.array([p[0] for p in pts])
    ys = np.array([p[1] for p in pts])
    lons, lats = back.transform(xs, ys)
    return [[round(float(la), 4), round(float(lo), 4)] for la, lo in zip(lats, lons)]


def main(world: str) -> None:
    coarse = _unpack_coarse(world)
    land = (coarse > 0.5).astype("uint8")
    tf = from_origin(X0 - COARSE_M / 2.0, Y1 + COARSE_M / 2.0, COARSE_M, COARSE_M)
    back = to_latlon()

    coast_rings: list[list[list[float]]] = []
    lake_rings: list[list[list[float]]] = []
    for geom_dict, val in shapes(land, mask=(land > 0), transform=tf):
        if val != 1:
            continue
        poly = shape(geom_dict)
        if poly.area < 1.5e6:
            continue
        ext = _simplify_ring(list(poly.exterior.coords), back, tol_m=320.0)
        if ext:
            coast_rings.append(ext)
        for interior in poly.interiors:
            if abs(shape({"type": "Polygon", "coordinates": [list(interior.coords)]}).area) < 4.0e6:
                continue
            hole = _simplify_ring(list(interior.coords), back, tol_m=320.0)
            if hole:
                lake_rings.append(hole)

    # Sort largest rings first and cap count for fast canvas rendering.
    coast_rings.sort(key=len, reverse=True)
    lake_rings.sort(key=len, reverse=True)
    coast_rings = coast_rings[:64]
    lake_rings = lake_rings[:32]

    # Theater geographic bounding box across coarse grid corners
    x1 = X0 + NX * TILE_M
    y0 = Y1 - NY * TILE_M
    xs = np.concatenate([
        np.linspace(X0, x1, 25),
        np.linspace(X0, x1, 25),
        np.full(25, X0),
        np.full(25, x1),
    ])
    ys = np.concatenate([
        np.full(25, Y1),
        np.full(25, y0),
        np.linspace(y0, Y1, 25),
        np.linspace(y0, Y1, 25),
    ])
    lons, lats = back.transform(xs, ys)
    payload = {
        "origin": {"lat": ORIGIN_LAT, "lon": ORIGIN_LON},
        "bounds": {
            "west": round(float(np.min(lons)), 4),
            "east": round(float(np.max(lons)), 4),
            "south": round(float(np.min(lats)), 4),
            "north": round(float(np.max(lats)), 4),
        },
        "coastlines": coast_rings,
        "inlandWaters": lake_rings,
    }
    raw = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    written = write_blob(f"{world}/map_vectors.js", "map_vectors", raw)
    print(f"wrote {world}/map_vectors.js ({len(coast_rings)} coastlines, {len(lake_rings)} lakes, {written / 1024:.1f} KB)")


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit("Usage: build_coastline.py <world_dir>")
    main(sys.argv[1])
