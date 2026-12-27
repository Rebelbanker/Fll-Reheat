#!/usr/bin/env python3
"""Download and mosaic Copernicus DEM GLO-30 (30 m COG) GeoTIFF tiles for the active theater.

Public anonymous HTTPS access via AWS Open Data (https://copernicus-dem-30m.s3.amazonaws.com).
Usage:
  SF2_THEATER_JSON=packs/oslo-1986/theater.json python3 tools/world/fetch_dem_glo30.py <out_dem.tif> [<cache_dir>]
"""
import math
import os
import ssl
import sys
import time
import urllib.error
import urllib.request

import numpy as np
import rasterio
from rasterio.merge import merge as rio_merge

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import WORLD_DIR, bbox_latlon  # noqa: E402

BASE_URL = "https://copernicus-dem-30m.s3.amazonaws.com"
NODATA = -9999.0


def cell_name(lat_s: int, lon_w: int) -> str:
    ns = f"N{lat_s:02d}" if lat_s >= 0 else f"S{abs(lat_s):02d}"
    ew = f"E{lon_w:03d}" if lon_w >= 0 else f"W{abs(lon_w):03d}"
    return f"Copernicus_DSM_COG_10_{ns}_00_{ew}_00_DEM"


def _ssl_context():
    try:
        import certifi
        return ssl.create_default_context(cafile=certifi.where())
    except Exception:
        return None


def fetch_tile(lat_s: int, lon_w: int, cache_dir: str) -> str | None:
    name = cell_name(lat_s, lon_w)
    out = os.path.join(cache_dir, f"{name}.tif")
    if os.path.exists(out) and os.path.getsize(out) > 1024:
        return out
    url = f"{BASE_URL}/{name}/{name}.tif"
    req = urllib.request.Request(url, headers={"User-Agent": "full-reheat-world-builder/1.0"})
    ctx = _ssl_context()
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=60, context=ctx) as resp:
                data = resp.read()
            tmp = out + ".part"
            with open(tmp, "wb") as f:
                f.write(data)
            os.replace(tmp, out)
            return out
        except urllib.error.HTTPError as e:
            if e.code in (403, 404):
                # Open-ocean 1x1 deg cells have no GLO-30 file; treat as sea.
                return None
            if attempt == 2:
                raise
        except Exception:  # noqa: BLE001
            if attempt == 2:
                raise
        time.sleep(1.0 + attempt)
    return None


def main(out_tif: str, cache_dir: str | None = None) -> None:
    t0 = time.time()
    cache = cache_dir or os.path.join(WORLD_DIR, "dem_cache")
    os.makedirs(cache, exist_ok=True)
    os.makedirs(os.path.dirname(os.path.abspath(out_tif)), exist_ok=True)

    xmin, xmax, ymin, ymax = bbox_latlon(pad_deg=0.35)
    lat_min = math.floor(ymin)
    lat_max = math.floor(ymax)
    lon_min = math.floor(xmin)
    lon_max = math.floor(xmax)

    paths: list[str] = []
    cells = [(la, lo) for la in range(lat_min, lat_max + 1) for lo in range(lon_min, lon_max + 1)]
    print(f"GLO-30 bbox ({xmin:.2f}..{xmax:.2f}, {ymin:.2f}..{ymax:.2f}) -> {len(cells)} degree cells", flush=True)
    for idx, (la, lo) in enumerate(cells, 1):
        p = fetch_tile(la, lo, cache)
        if p:
            paths.append(p)
        if idx % 6 == 0 or idx == len(cells):
            print(f"  checked {idx}/{len(cells)} cells, {len(paths)} land tiles present ({time.time() - t0:.1f}s)", flush=True)

    if not paths:
        raise RuntimeError(f"No Copernicus GLO-30 tiles found in bbox {(xmin, xmax, ymin, ymax)}")

    srcs = [rasterio.open(p) for p in paths]
    try:
        mosaic, transform = rio_merge(srcs, nodata=NODATA, dtype="float32")
        mosaic = np.where(np.isnan(mosaic), NODATA, mosaic).astype("float32")
        profile = srcs[0].profile.copy()
        profile.update(
            driver="GTiff",
            height=mosaic.shape[1],
            width=mosaic.shape[2],
            transform=transform,
            dtype="float32",
            nodata=NODATA,
            compress="deflate",
            tiled=True,
        )
        with rasterio.open(out_tif, "w", **profile) as dst:
            dst.write(mosaic)
    finally:
        for s in srcs:
            s.close()

    print(f"wrote {out_tif} ({mosaic.shape[2]}x{mosaic.shape[1]} px, {os.path.getsize(out_tif) / 1e6:.1f} MB) in {time.time() - t0:.1f}s")


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit("Usage: fetch_dem_glo30.py <out_dem.tif> [<cache_dir>]")
    main(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else None)
