#!/usr/bin/env python3
"""Cut the Sentinel-2 cloudless satellite photo into one detail image per land tile, plus one small overview image per tile.

Each tile image covers the tile square plus a 6 pixel border on every side, so neighbouring tiles blend without a seam line.
Detail: 1548 x 1548 px (8.3 m per pixel in the middle). Overview: 258 x 258 px (50 m per pixel), the detail image shrunk 6x.
Both are lossy WebP. The photo is re-projected from web mercator into the sim's local plane, pixel by pixel.

Source: Sentinel-2 cloudless (EOX IT Services GmbH; contains modified Copernicus Sentinel data 2024), CC BY-NC-SA 4.0.

Usage: python3 tools/world/build_imagery.py <world_dir> <eox_cache_dir> [--only tx,ty ...] [--quality 70]
Writes <world>/i/i_<tx>_<ty>.js and <world>/ov_cache/<tx>_<ty>.webp (assembled into ov.js by pack_world.py).
"""
import json
import math
import multiprocessing as mp
import os
import sys
import time

import cv2
import numpy as np

sys.path.insert(0, os.path.dirname(__file__))
from common import IMG_BORDER, IMG_PX, OV_PX, TILE_M, to_latlon, tile_north, tile_west, write_blob  # noqa: E402
from fetch_eox import Z, fetch  # noqa: E402

N = IMG_PX + 2 * IMG_BORDER  # 1548
SHRINK = IMG_PX // OV_PX  # 6
assert IMG_PX % OV_PX == 0 and IMG_BORDER % SHRINK == 0, 'the overview must line up with the detail photo'
NOV = OV_PX + 2 * (IMG_BORDER // SHRINK)  # 258
PIXEL_M = TILE_M / IMG_PX
SEA_BGR = (62, 48, 24)  # dark blue-grey, used where a source tile is missing
world, cache = sys.argv[1], sys.argv[2]
quality = int(sys.argv[sys.argv.index("--quality") + 1]) if "--quality" in sys.argv else 70
inv = to_latlon()


def render(args):
    tx, ty = args
    west, north = tile_west(tx), tile_north(ty)
    i = np.arange(N, dtype="float64")
    xs = west + (i - IMG_BORDER + 0.5) * PIXEL_M
    ys = north - (i - IMG_BORDER + 0.5) * PIXEL_M
    gx, gy = np.meshgrid(xs, ys)
    lon, lat = inv.transform(gx.ravel(), gy.ravel())
    lon, lat = lon.reshape(N, N), lat.reshape(N, N)
    n = 2.0 ** Z * 256
    mx = (lon + 180.0) / 360.0 * n
    my = (1.0 - np.arcsinh(np.tan(np.radians(lat))) / math.pi) / 2.0 * n
    x0, x1 = int(mx.min() // 256) - 1, int(mx.max() // 256) + 1
    y0, y1 = int(my.min() // 256) - 1, int(my.max() // 256) + 1
    mosaic = np.empty(((y1 - y0 + 1) * 256, (x1 - x0 + 1) * 256, 3), dtype="uint8")
    mosaic[:] = SEA_BGR
    for sx in range(x0, x1 + 1):
        for sy in range(y0, y1 + 1):
            path = f"{cache}/{Z}/{sx}/{sy}.jpg"
            if not os.path.exists(path):
                fetch((sx, sy, cache))  # a border tile the first download did not list
            img = cv2.imread(path) if os.path.exists(path) else None
            if img is not None and img.shape[:2] == (256, 256):
                mosaic[(sy - y0) * 256 : (sy - y0 + 1) * 256, (sx - x0) * 256 : (sx - x0 + 1) * 256] = img
    map_x = (mx - x0 * 256 - 0.5).astype("float32")
    map_y = (my - y0 * 256 - 0.5).astype("float32")
    img = cv2.remap(mosaic, map_x, map_y, cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)
    ok, detail = cv2.imencode(".webp", img, [cv2.IMWRITE_WEBP_QUALITY, quality])
    ov = cv2.resize(img, (NOV, NOV), interpolation=cv2.INTER_AREA)
    ok2, overview = cv2.imencode(".webp", ov, [cv2.IMWRITE_WEBP_QUALITY, max(quality, 75)])
    size = write_blob(f"{world}/i/i_{tx}_{ty}.js", f"i_{tx}_{ty}", detail.tobytes())
    os.makedirs(f"{world}/ov_cache", exist_ok=True)
    open(f"{world}/ov_cache/{tx}_{ty}.webp", "wb").write(overview.tobytes())
    return tx, ty, len(detail), len(overview), size, float(img.mean())


if __name__ == "__main__":
    tiles = json.load(open(f"{world}/terrain_tiles.json"))["tiles"].values()
    todo = [(t["tx"], t["ty"]) for t in tiles]
    if "--only" in sys.argv:
        only = {tuple(int(v) for v in s.split(",")) for s in sys.argv[sys.argv.index("--only") + 1 :] if "," in s}
        todo = [t for t in todo if t in only]
    t0 = time.time()
    tot_d = tot_o = tot_f = 0
    with mp.Pool(2) as pool:
        for k, (tx, ty, d, o, f, mean) in enumerate(pool.imap_unordered(render, todo), 1):
            tot_d += d
            tot_o += o
            tot_f += f
            if len(todo) <= 12 or k % 50 == 0:
                print(f"{k}/{len(todo)}  tile {tx},{ty}: detail {d / 1024:.0f} KB, overview {o / 1024:.1f} KB, mean brightness {mean:.0f}  [{time.time() - t0:.0f}s]", flush=True)
    print(f"done: {len(todo)} tiles, detail {tot_d / 1e6:.1f} MB, overview {tot_o / 1e6:.1f} MB, files on disk {tot_f / 1e6:.1f} MB", flush=True)
