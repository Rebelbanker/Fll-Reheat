#!/usr/bin/env python3
"""Cinematic Build C2: cut the IslandsDEM into fine "detail" height tiles that sit beside the 64 m tiles.

The 64 m tiles (world/h/, build_terrain.py) stay as they are: the mesh, the sim's HeightField and every other build script
keep using them. This script adds a second, sharper layer that the renderer samples for per-pixel normals and the slope and
curvature masks near the camera.

Same tiles, same local plane, same file format as build_terrain.py (common.py): tile (tx, ty) is 12.8 km square, and each
file is a .js blob of 16-bit heights (5 cm steps), left-neighbour deltas, zlib.

  --step 20  (default) 641 x 641 posts per tile, 20 m apart  -> world/d/d_<tx>_<ty>.js   (whole country)
  --step 10  1281 x 1281 posts, 10 m apart                    -> world/d10/d10_<tx>_<ty>.js (campaign-area pack; needs the 10 m DEM)

Post (i, j) sits exactly at (west + i*step, north - j*step). The detail layer shares the tile corners and edges with the
64 m posts but not the posts in between (64 is not a multiple of 20). That is fine: it only shades and masks, it never moves
a vertex, so the sim and the drawn mesh still agree.

Source: IslandsDEM v1.0, National Land Survey of Iceland (Landmaelingar Islands), CC BY 4.0, derived from ArcticDEM.
Sea (no data) is 0 m, as in build_terrain.py. Only tiles that build_terrain.py found to have land are written.

Usage:
  python3 tools/world/build_detail.py <dem.tif> [world_dir] [--step 20|10] [--tiles tx_ty,tx_ty,...] [--bbox tx0,ty0,tx1,ty1]
         [--force]
A tile whose file already exists is skipped unless --force, so a stopped run can be restarted.
Writes <world>/<d|d10>/detail_tiles.json with per-tile min/max and the step, for the game's loader.
"""
from __future__ import annotations

import argparse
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
from common import LOCAL, TILE_M, pack_heights, read_blob, tile_north, tile_west, write_blob  # noqa: E402

MARGIN_M = 200.0


def land_tiles(world: str) -> list[tuple[int, int]]:
    """Land tiles as build_terrain.py listed them: terrain_tiles.json if it is there, else the shipped world/index.js."""
    js = f"{world}/terrain_tiles.json"
    if os.path.exists(js):
        tiles = json.load(open(js))["tiles"].values()
        return sorted((t["tx"], t["ty"]) for t in tiles)
    index = json.loads(read_blob(f"{world}/index.js"))
    return sorted(tuple(int(v) for v in k.split("_")) for k in index["tiles"])


def tile_window(ds, to_dem: Transformer, tx: int, ty: int):
    """DEM pixel window covering tile (tx, ty) plus a margin (the DEM grid is rotated a little from true north)."""
    west, north = tile_west(tx), tile_north(ty)
    s = np.linspace(-MARGIN_M, TILE_M + MARGIN_M, 17)
    xs = np.concatenate([west + s, west + s, np.full_like(s, west - MARGIN_M), np.full_like(s, west + TILE_M + MARGIN_M)])
    ys = np.concatenate([np.full_like(s, north + MARGIN_M), np.full_like(s, north - TILE_M - MARGIN_M), north - s, north - s])
    px, py = to_dem.transform(xs, ys)
    r0, c0 = ds.index(px.min(), py.max())
    r1, c1 = ds.index(px.max(), py.min())
    r0, c0, r1, c1 = max(r0, 0), max(c0, 0), min(r1 + 1, ds.height), min(c1 + 1, ds.width)
    if r1 <= r0 or c1 <= c0:
        return None
    return Window(c0, r0, c1 - c0, r1 - r0)


def detail_heights(ds, to_dem: Transformer, tx: int, ty: int, step: float) -> np.ndarray | None:
    """Heights in metres on the tile's step-metre posts, or None if the tile has no land in the DEM."""
    win = tile_window(ds, to_dem, tx, ty)
    if win is None:
        return None
    src = ds.read(1, window=win).astype("float32")
    nodata = ds.nodata
    bad = (src < -500) | ~np.isfinite(src)
    if nodata is not None:
        bad |= np.isclose(src, nodata)
    src = np.where(bad, np.nan, src)
    if np.isnan(src).all():
        return None
    cells = int(round(TILE_M / step))
    n = cells + 1
    dst = np.full((n, n), np.nan, dtype="float32")
    west, north = tile_west(tx), tile_north(ty)
    dst_tf = from_origin(west - step / 2, north + step / 2, step, step)
    # Bilinear: source and target spacing are about equal, so averaging would only blur; bilinear keeps ridgelines.
    reproject(source=src, destination=dst, src_transform=ds.window_transform(win), src_crs=ds.crs, dst_transform=dst_tf,
              dst_crs=LOCAL, resampling=Resampling.bilinear, src_nodata=np.nan, dst_nodata=np.nan)
    valid = ~np.isnan(dst)
    if not valid.any():
        return None
    return np.maximum(np.where(valid, dst, 0.0), -2.0)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("dem")
    ap.add_argument("world", nargs="?", default=os.environ.get("SF2_WORLD_DIR", "world"))
    ap.add_argument("--step", type=float, default=20.0, choices=[20.0, 10.0])
    ap.add_argument("--tiles", default="")
    ap.add_argument("--bbox", default="")
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--round", type=float, default=0.0, help="heights to the nearest so many metres, for smaller files (0 = the 5 cm steps of the format)")
    ap.add_argument("--min-relief", type=float, default=0.0, help="leave out tiles flatter than this, metres: the 64 m heights say all there is to say")
    a = ap.parse_args()

    sub = "d" if a.step == 20.0 else "d10"
    out = f"{a.world}/{sub}"
    os.makedirs(out, exist_ok=True)
    tiles = land_tiles(a.world)
    if a.tiles:
        want = {tuple(int(v) for v in t.split("_")) for t in a.tiles.split(",")}
        tiles = [t for t in tiles if t in want]
    if a.bbox:
        tx0, ty0, tx1, ty1 = (int(v) for v in a.bbox.split(","))
        tiles = [t for t in tiles if tx0 <= t[0] <= tx1 and ty0 <= t[1] <= ty1]

    meta_path = f"{out}/detail_tiles.json"
    meta = json.load(open(meta_path)) if os.path.exists(meta_path) else {"step": a.step, "tiles": {}}
    if meta.get("step") != a.step:
        sys.exit(f"{meta_path} was built with step {meta.get('step')}, not {a.step}")
    posts = int(round(TILE_M / a.step)) + 1
    meta["posts"] = posts

    t0, written, skipped, total_bytes = time.time(), 0, 0, 0
    with rasterio.open(a.dem) as ds:
        res = abs(ds.transform.a)
        print("DEM", ds.width, "x", ds.height, "crs", ds.crs, "pixel", res, "m, nodata", ds.nodata, flush=True)
        if res > a.step * 1.01:
            print(f"warning: DEM pixels are {res} m, coarser than the {a.step} m posts asked for", flush=True)
        to_dem = Transformer.from_crs(LOCAL, ds.crs, always_xy=True)
        for k, (tx, ty) in enumerate(tiles):
            key = f"{sub}_{tx}_{ty}"
            path = f"{out}/{key}.js"
            if os.path.exists(path) and not a.force and f"{tx}_{ty}" in meta["tiles"]:
                skipped += 1
                continue
            h = detail_heights(ds, to_dem, tx, ty, a.step)
            if h is None or h.max() <= 0.05:
                meta["tiles"].pop(f"{tx}_{ty}", None)
                continue
            if h.max() - h.min() < a.min_relief:
                continue
            if a.round:
                h = np.round(h / a.round) * a.round
            total_bytes += write_blob(path, key, pack_heights(h))
            meta["tiles"][f"{tx}_{ty}"] = [round(float(h.min()), 1), round(float(h.max()), 1)]
            written += 1
            if written % 20 == 0:
                json.dump(meta, open(meta_path, "w"))
                print(f"{k + 1}/{len(tiles)} tiles, {written} written, {total_bytes / 1e6:.0f} MB, {time.time() - t0:.0f}s", flush=True)
    json.dump(meta, open(meta_path, "w"))
    print(f"done: {written} written, {skipped} already there, {len(meta['tiles'])} in {meta_path}, "
          f"{total_bytes / 1e6:.0f} MB this run, {time.time() - t0:.0f}s")


if __name__ == "__main__":
    main()
