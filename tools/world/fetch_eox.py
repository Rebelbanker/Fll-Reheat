#!/usr/bin/env python3
"""Download the Sentinel-2 cloudless satellite tiles (EOX, web mercator zoom 13, about 8 m per pixel at Iceland's latitude)
that cover every land tile of the world, into a local cache folder.

Source: "Sentinel-2 cloudless - https://s2maps.eu by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2024)".
Licence: CC BY-NC-SA 4.0 (non-commercial, share-alike). Fine for freeware; see ATTRIBUTION.md.

Usage: python3 tools/world/fetch_eox.py <world_dir> <cache_dir> [--dry-run]
"""
import json
import math
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import requests

sys.path.insert(0, os.path.dirname(__file__))
from common import IMG_BORDER, IMG_PX, TILE_M, theater_config, to_latlon, tile_north, tile_west  # noqa: E402

_IMG_CFG = theater_config().get("imagery", {})
Z = int(_IMG_CFG.get("zoom", 13))
LAYER = str(_IMG_CFG.get("layer", "s2cloudless-2024_3857"))
URL = "https://tiles.maps.eox.at/wmts/1.0.0/" + LAYER + "/default/g/{z}/{y}/{x}.jpg"


def merc_tile(lon, lat, z=Z):
    n = 2 ** z
    x = (np.asarray(lon) + 180.0) / 360.0 * n
    y = (1.0 - np.arcsinh(np.tan(np.radians(lat))) / math.pi) / 2.0 * n
    return x, y


def needed_tiles(world_dir):
    tiles = json.load(open(f"{world_dir}/terrain_tiles.json"))["tiles"].values()
    inv = to_latlon()
    need = set()
    pad = TILE_M / IMG_PX * (IMG_BORDER + 2)
    for t in tiles:
        west, north = tile_west(t["tx"]), tile_north(t["ty"])
        s = np.linspace(-pad, TILE_M + pad, 33)
        xs = np.concatenate([west + s, west + s, np.full_like(s, west - pad), np.full_like(s, west + TILE_M + pad)])
        ys = np.concatenate([np.full_like(s, north + pad), np.full_like(s, north - TILE_M - pad), north - s, north - s])
        lon, lat = inv.transform(xs, ys)
        mx, my = merc_tile(lon, lat)
        for x in range(int(mx.min()), int(mx.max()) + 1):
            for y in range(int(my.min()), int(my.max()) + 1):
                need.add((x, y))
    return sorted(need)


def fetch(args):
    x, y, cache = args
    path = f"{cache}/{Z}/{x}/{y}.jpg"
    if os.path.exists(path) and os.path.getsize(path) > 0:
        return 0
    for attempt in range(5):
        try:
            r = requests.get(URL.format(z=Z, x=x, y=y), timeout=30)
            if r.status_code == 200 and len(r.content) > 100:
                os.makedirs(os.path.dirname(path), exist_ok=True)
                tmp = f"{path}.{os.getpid()}.part"
                with open(tmp, "wb") as f:
                    f.write(r.content)
                os.replace(tmp, path)
                return len(r.content)
            if r.status_code == 404:
                return -1
        except requests.RequestException:
            pass
        time.sleep(1.5 * (attempt + 1))
    return -2


if __name__ == "__main__":
    world_dir, cache = sys.argv[1], sys.argv[2]
    need = needed_tiles(world_dir)
    have = sum(1 for x, y in need if os.path.exists(f"{cache}/{Z}/{x}/{y}.jpg"))
    print(f"{len(need)} source tiles needed, {have} already cached", flush=True)
    if "--dry-run" in sys.argv:
        sys.exit(0)
    t0 = time.time()
    done = nbytes = failed = 0
    with ThreadPoolExecutor(max_workers=12) as pool:
        for res in pool.map(fetch, [(x, y, cache) for x, y in need]):
            done += 1
            if res > 0:
                nbytes += res
            if res < 0:
                failed += 1
            if done % 1000 == 0:
                print(f"{done}/{len(need)} tiles, {nbytes / 1e6:.0f} MB, {failed} failed, {time.time() - t0:.0f}s", flush=True)
    print(f"finished: {done} tiles, {nbytes / 1e6:.0f} MB new, {failed} failed, {time.time() - t0:.0f}s", flush=True)
