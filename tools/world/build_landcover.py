#!/usr/bin/env python3
"""Build the ground-cover map: what the ground is made of (grass, moss, lava rock, snow, trees ...) for every land tile.

Sources (both free to use with credit):
  ESA WorldCover 10 m 2021 v200 (CC BY 4.0), the eight 3-degree tiles that cover Iceland, as downloaded GeoTIFFs.
  Iceland's own forest map: Copernicus High Resolution Layers tree-cover density and dominant leaf type (fetch_forest.py).
WorldCover calls most Icelandic birch wood "shrub" or "grass" because the trees are under 5 m tall, the national forest map
knows better, so the forest map decides where the trees are and WorldCover decides everything else.

One byte per 20 m cell, 640 x 640 cells per tile:
   bits 0-3  ground class: 0 none/sea, 1 grass, 2 moss and lichen, 3 bare rock, gravel and lava, 4 snow and ice, 5 wetland,
             6 shrub and heath, 7 forest, 8 field, 9 built-up, 10 inland water
   bits 4-6  tree canopy cover 0..7 (0 = none, 7 = full cover) for every class, so the tree planter can thin out edges
   bit 7     1 = conifer (spruce, pine, larch), 0 = broadleaved (birch, willow, poplar)
Rows are delta-coded and zlib-compressed like the other tile files.

Usage: python3 tools/world/build_landcover.py <worldcover_dir> <forest_dir> <world_dir>
Writes <world>/lc_cache/<tx>_<ty>.bin and <world>/lc_tiles.json; pack_world.py bundles them into world/lc/lc_<tx>_<ty>.js (one small file per tile).
"""
import glob
import json
import os
import re
import sys
import time
import zlib

import numpy as np
import rasterio
from pyproj import Transformer
from rasterio.windows import Window

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import LOCAL, TILE_M, tile_north, tile_west  # noqa: E402

CELL_M = 20.0
CELLS = int(TILE_M / CELL_M)  # 640

# WorldCover value -> our class
WC_CLASS = {10: 7, 20: 6, 30: 1, 40: 8, 50: 9, 60: 3, 70: 4, 80: 10, 90: 5, 95: 5, 100: 2}
TREE_TCD_MIN = 15  # percent canopy cover at which a cell counts as forest


def pack(q: np.ndarray) -> bytes:
    d = q.copy()
    d[:, 1:] = (q[:, 1:].astype("int16") - q[:, :-1].astype("int16")).astype("uint8")
    return zlib.compress(d.tobytes(), 9)


def main(wc_dir: str, forest_dir: str, world: str) -> None:
    os.makedirs(f"{world}/lc_cache", exist_ok=True)
    tiles = json.load(open(f"{world}/terrain_tiles.json"))["tiles"].values()
    has_forest = bool(forest_dir and os.path.exists(f"{forest_dir}/grid.json"))
    if has_forest:
        grid = json.load(open(f"{forest_dir}/grid.json"))
        tcd = np.load(f"{forest_dir}/tcd.npy", mmap_mode="r")
        dlt = np.load(f"{forest_dir}/dlt.npy", mmap_mode="r")
        to_isn = Transformer.from_crs(LOCAL, grid["crs"], always_xy=True)
    else:
        grid = tcd = dlt = to_isn = None
    to_ll = Transformer.from_crs(LOCAL, "EPSG:4326", always_xy=True)
    src = {}
    for f in glob.glob(f"{wc_dir}/*_Map.tif"):
        m = re.search(r"_([NS])(\d\d)([EW])(\d\d\d)_Map", f)
        lat0 = int(m.group(2)) * (1 if m.group(1) == "N" else -1)
        lon0 = int(m.group(4)) * (1 if m.group(3) == "E" else -1)
        src[(lat0, lon0)] = f
    lut = np.zeros(256, dtype="uint8")
    for k, v in WC_CLASS.items():
        lut[k] = v
    kept, t0, total = {}, time.time(), 0
    centre = (np.arange(CELLS) + 0.5) * CELL_M
    for n, t in enumerate(tiles):
        tx, ty = t["tx"], t["ty"]
        xs, ys = tile_west(tx) + centre, tile_north(ty) - centre
        X, Y = np.meshgrid(xs, ys)
        lon, lat = to_ll.transform(X, Y)
        wc = np.zeros((CELLS, CELLS), dtype="uint8")
        for (lat0, lon0), f in src.items():
            inside = (lat >= lat0) & (lat < lat0 + 3) & (lon >= lon0) & (lon < lon0 + 3)
            if not inside.any():
                continue
            with rasterio.open(f) as ds:
                col = np.floor((lon[inside] - ds.bounds.left) / ds.res[0]).astype(int)
                row = np.floor((ds.bounds.top - lat[inside]) / ds.res[1]).astype(int)
                c0, c1, r0, r1 = col.min(), col.max() + 1, row.min(), row.max() + 1
                a = ds.read(1, window=Window(c0, r0, c1 - c0, r1 - r0))
                wc[inside] = a[row - r0, col - c0]
        cls = lut[wc]
        sea = wc == 0
        if has_forest:
            px, py = to_isn.transform(X, Y)
            gc = np.clip(np.floor((px - grid["west"]) / grid["pixelM"]).astype(int), 0, grid["w"] - 1)
            gr = np.clip(np.floor((grid["north"] - py) / grid["pixelM"]).astype(int), 0, grid["h"] - 1)
            r0, r1, c0, c1 = gr.min(), gr.max() + 1, gc.min(), gc.max() + 1
            cover = np.asarray(tcd[r0:r1, c0:c1])[gr - r0, gc - c0].astype("int32")
            leaf = np.asarray(dlt[r0:r1, c0:c1])[gr - r0, gc - c0]
            # WorldCover trees the forest map missed still get a modest canopy.
            cover = np.where((wc == 10) & (cover < 40), 60, cover)
        else:
            # Global fallback without Copernicus HRL forest rasters: derive canopy directly from ESA WorldCover tree class (10).
            cover = np.where(wc == 10, 75, 0).astype("int32")
            leaf = np.where(wc == 10, 2, 0).astype("uint8")  # default mixed/conifer-friendly code
        forest = (cover >= TREE_TCD_MIN) & ~sea & (wc != 80) & (wc != 70) & (wc != 50)
        cls = np.where(forest, 7, cls).astype("uint8")
        cls = np.where(sea, 0, cls).astype("uint8")
        dens = np.clip(np.round(cover / 100.0 * 7.0), 0, 7).astype("uint8")
        dens = np.where(forest | (cover >= 8), np.maximum(dens, 1), 0).astype("uint8")
        conifer = ((leaf == 2) & (dens > 0)).astype("uint8")
        q = (cls | (dens << 4) | (conifer << 7)).astype("uint8")
        if not (cls > 0).any():
            continue
        blob = pack(q)
        open(f"{world}/lc_cache/{tx}_{ty}.bin", "wb").write(blob)
        kept[f"{tx}_{ty}"] = {"tx": tx, "ty": ty, "bytes": len(blob), "forestCells": int(forest.sum())}
        total += len(blob)
        if (n + 1) % 50 == 0:
            print(f"{n + 1} tiles, {total / 1e6:.1f} MB, {time.time() - t0:.0f}s", flush=True)
    json.dump({"tiles": kept, "cells": CELLS, "cellM": CELL_M}, open(f"{world}/lc_tiles.json", "w"))
    print(f"done: {len(kept)} tiles, {total / 1e6:.1f} MB packed, {sum(v['forestCells'] for v in kept.values()) * CELL_M * CELL_M / 1e6:.0f} km2 forest, {time.time() - t0:.0f}s")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2], sys.argv[3])
