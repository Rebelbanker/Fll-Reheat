#!/usr/bin/env python3
"""Cut the national 20 m DEM into 12.8 km height tiles (64 m posts) plus one always-loaded coarse grid (256 m posts).

Source: IslandsDEM v1.0 20 m, National Land Survey of Iceland (CC BY 4.0), built from ArcticDEM. Heights are metres above sea
level. No data over the ocean: treated as sea level (0), exactly as the old Keflavik tile did.

Usage: python3 tools/world/build_terrain.py <dem.tif> <out_world_dir>
Writes: <out>/h/h_<tx>_<ty>.js   one per tile that has land, and <out>/coarse.js
        <out>/terrain_tiles.json  list of land tiles with min/max heights (read by the other build scripts)
"""
import json
import os
import sys
import time

import numpy as np
import rasterio
from pyproj import Transformer
from rasterio.transform import from_origin
from rasterio.warp import Resampling, reproject
from rasterio.windows import Window

sys.path.insert(0, os.path.dirname(__file__))
from common import (COARSE_CELLS, COARSE_M, LOCAL, NX, NY, POSTS, POST_M, TILE_M, X0, Y1,  # noqa: E402
                    pack_heights, tile_north, tile_west, write_blob)

dem_path, out = sys.argv[1], sys.argv[2]
os.makedirs(out, exist_ok=True)

land_tiles = {}
coarse = np.zeros((NY * COARSE_CELLS + 1, NX * COARSE_CELLS + 1), dtype="float32")
total_bytes = 0
t0 = time.time()

with rasterio.open(dem_path) as ds:
    to_isn = Transformer.from_crs(LOCAL, ds.crs, always_xy=True)
    nodata = ds.nodata
    print("DEM", ds.width, "x", ds.height, "crs", ds.crs, "nodata", nodata, flush=True)
    for ty in range(NY):
        for tx in range(NX):
            west, north = tile_west(tx), tile_north(ty)
            # Footprint of the tile (plus a margin for the averaging windows) in the DEM's own grid. Sample the edges, because
            # grid north is not quite true north this far from the DEM's central meridian.
            s = np.linspace(-200.0, TILE_M + 200.0, 17)
            xs = np.concatenate([west + s, west + s, np.full_like(s, west - 200), np.full_like(s, west + TILE_M + 200)])
            ys = np.concatenate([np.full_like(s, north + 200), np.full_like(s, north - TILE_M - 200), north - s, north - s])
            px, py = to_isn.transform(xs, ys)
            r0, c0 = ds.index(px.min(), py.max())
            r1, c1 = ds.index(px.max(), py.min())
            r0, c0, r1, c1 = max(r0, 0), max(c0, 0), min(r1 + 1, ds.height), min(c1 + 1, ds.width)
            if r1 <= r0 or c1 <= c0:
                continue
            win = Window(c0, r0, c1 - c0, r1 - r0)
            src = ds.read(1, window=win).astype("float32")
            nodata_mask = np.isclose(src, nodata) if nodata is not None else False
            src = np.where(nodata_mask | (src < -500) | ~np.isfinite(src), np.nan, src)
            if np.isnan(src).all():
                continue
            tf = ds.window_transform(win)

            def resample(cells: int, step: float) -> np.ndarray:
                n = cells + 1
                dst = np.full((n, n), np.nan, dtype="float32")
                # Post (i, j) sits at (west + i*step, north - j*step) and averages the cell centred on it.
                dst_tf = from_origin(west - step / 2, north + step / 2, step, step)
                reproject(source=src, destination=dst, src_transform=tf, src_crs=ds.crs, dst_transform=dst_tf,
                          dst_crs=LOCAL, resampling=Resampling.average, src_nodata=np.nan, dst_nodata=np.nan)
                return dst

            fine = resample(POSTS - 1, POST_M)
            valid = ~np.isnan(fine)
            if not valid.any():
                continue
            fine = np.where(valid, fine, 0.0)
            fine = np.maximum(fine, -2.0)  # tiny negative values at the coast are noise
            cs = resample(COARSE_CELLS, COARSE_M)
            cs = np.maximum(np.where(np.isnan(cs), 0.0, cs), -2.0)
            coarse[ty * COARSE_CELLS : ty * COARSE_CELLS + COARSE_CELLS + 1, tx * COARSE_CELLS : tx * COARSE_CELLS + COARSE_CELLS + 1] = np.maximum(
                coarse[ty * COARSE_CELLS : ty * COARSE_CELLS + COARSE_CELLS + 1, tx * COARSE_CELLS : tx * COARSE_CELLS + COARSE_CELLS + 1], cs)
            if fine.max() <= 0.05:
                continue  # all water: no file, the loader treats a missing tile as open sea
            total_bytes += write_blob(f"{out}/h/h_{tx}_{ty}.js", f"h_{tx}_{ty}", pack_heights(fine))
            land_tiles[f"{tx}_{ty}"] = {"tx": tx, "ty": ty, "min": round(float(fine.min()), 1), "max": round(float(fine.max()), 1),
                                        "landFrac": round(float((fine > 0.05).mean()), 3)}
        print(f"row {ty + 1}/{NY}: {len(land_tiles)} land tiles, {total_bytes / 1e6:.1f} MB written, {time.time() - t0:.0f}s", flush=True)

write_blob(f"{out}/coarse.js", "coarse", pack_heights(coarse))
json.dump({"tiles": land_tiles}, open(f"{out}/terrain_tiles.json", "w"))
tx_all = [v["tx"] for v in land_tiles.values()]
ty_all = [v["ty"] for v in land_tiles.values()]
print("land tile columns", min(tx_all), "-", max(tx_all), " rows", min(ty_all), "-", max(ty_all), " of grid", NX, "x", NY)
print("coarse grid", coarse.shape, "max", float(coarse.max()))
print("done", f"{time.time() - t0:.0f}s")
