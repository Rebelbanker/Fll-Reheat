#!/usr/bin/env python3
"""Cut a terrain patch around Keflavik out of the Icelandic national 10 m DEM.

Source: IslandsDEM v1.0, National Land Survey of Iceland (Landmaelingar Islands), CC BY 4.0,
built from ArcticDEM. Heights are metres above sea level (orthometric, corrected with IceGeoid).

The DEM is stored in ISN93 / Lambert (EPSG:3057). The sim world is a local tangent plane
centred on the airport (x east, y north, z up, metres, TRUE north). This avoids the roughly
3 degree difference between grid north and true north that Lambert has this far from its
central meridian. We resample the DEM onto that local grid and write a small binary tile.

Usage: python3 tools/terrain/build_keflavik.py [half_size_m] [post_spacing_m]
"""
import json, math, os, sys, time
import numpy as np
import rasterio
from rasterio.windows import Window
from rasterio.warp import reproject, Resampling
from rasterio.transform import from_origin
from pyproj import Transformer, CRS

URL = "/vsicurl/https://ftp.lmi.is/gisdata/raster/IslandsDEMv1.0_10x10m_isn93_zmasl.tif"
# Airport reference point (BIKF). Runway 10/28 thresholds are in content/airfields/bikf.json.
ORIGIN_LAT, ORIGIN_LON = 63.9850, -22.6056

half = float(sys.argv[1]) if len(sys.argv) > 1 else 16000.0   # metres from origin to each edge
step = float(sys.argv[2]) if len(sys.argv) > 2 else 64.0      # metres between posts
n = int(round(2 * half / step)) + 1                           # posts per side

os.environ.setdefault("CURL_CA_BUNDLE", os.path.expanduser("~/.ccr/ca-bundle.crt"))
t0 = time.time()
with rasterio.Env(GDAL_HTTP_MULTIRANGE="YES", GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR",
                  CPL_VSIL_CURL_ALLOWED_EXTENSIONS=".tif", GDAL_HTTP_MAX_RETRY="3"):
    with rasterio.open(URL) as ds:
        to_isn = Transformer.from_crs("EPSG:4326", ds.crs, always_xy=True)
        ox, oy = to_isn.transform(ORIGIN_LON, ORIGIN_LAT)
        # Local grid corners -> bounding box in ISN93 (grid north differs from true north a little).
        pad = half * 1.08 + 200
        r0, c0 = ds.index(ox - pad, oy + pad)
        r1, c1 = ds.index(ox + pad, oy - pad)
        win = Window(c0, r0, c1 - c0 + 1, r1 - r0 + 1)
        src = ds.read(1, window=win).astype("float32")
        src_tf = ds.window_transform(win)
        nodata = ds.nodata
        src_crs = ds.crs
print(f"read {src.shape} in {time.time()-t0:.1f}s")
src = np.where(np.isclose(src, nodata) | (src < -500), np.nan, src)

# Local azimuthal-equidistant plane at the airport: x east, y north (true), metres.
local = CRS.from_proj4(f"+proj=aeqd +lat_0={ORIGIN_LAT} +lon_0={ORIGIN_LON} +x_0=0 +y_0=0 +datum=WGS84 +units=m")
# Destination grid, y up: row 0 is the NORTH edge.
dst_tf = from_origin(-half, half, step, step)
dst = np.full((n, n), np.nan, dtype="float32")

# reproject() wants a source CRS that GDAL knows how to transform to the destination.
reproject(source=src, destination=dst, src_transform=src_tf, src_crs=src_crs,
          dst_transform=dst_tf, dst_crs=local, resampling=Resampling.average,
          src_nodata=np.nan, dst_nodata=np.nan)
print(f"resampled to {dst.shape} in {time.time()-t0:.1f}s")

sea = np.isnan(dst)
dst = np.where(sea, 0.0, dst)          # no data over the ocean: treat as sea level
dst = np.maximum(dst, -2.0)            # tiny negative values are noise at the coast
valid = ~sea
print("height min/max (land):", float(dst[valid].min()), float(dst[valid].max()), "land fraction", float(valid.mean()))

# Store north-to-south rows, float32 little-endian. 16 km half-size at 64 m is about 1 MB.
out = "content/terrain/keflavik"
os.makedirs(out, exist_ok=True)
dst.astype("<f4").tofile(f"{out}/height.f32")
meta = {
    "name": "keflavik",
    "crs": "local tangent plane: x east, y north (true north), z up, metres",
    "origin_lat": ORIGIN_LAT, "origin_lon": ORIGIN_LON,
    "projection": local.to_proj4(),
    "size": n, "post_spacing_m": step, "half_size_m": half,
    "row_order": "north_to_south", "col_order": "west_to_east",
    "format": "float32 little-endian, metres above sea level (0 over water)",
    "min_height_m": float(dst.min()), "max_height_m": float(dst.max()),
    "source": "IslandsDEM v1.0 10 m, National Land Survey of Iceland (CC BY 4.0), derived from ArcticDEM; resampled by averaging",
    "source_url": "https://ftp.lmi.is/gisdata/raster/IslandsDEMv1.0_10x10m_isn93_zmasl.tif",
    "licence": "CC BY 4.0",
}
json.dump(meta, open(f"{out}/meta.json", "w"), indent=2)

# Sample the height at the airport reference point for a sanity check against the published 52 m.
ci = int(round((0 + half) / step)); ri = int(round((half - 0) / step))
print("height at airport reference point:", float(dst[ri, ci]), "m (published field elevation about 52 m)")

# Hillshade preview, to look at.
from PIL import Image
z = dst.astype("float64")
gy, gx = np.gradient(z, step)
az, alt = math.radians(315), math.radians(40)
slope = np.arctan(2.0 * np.hypot(gx, gy))
aspect = np.arctan2(-gx, gy)
hs = np.sin(alt) * np.cos(slope) + np.cos(alt) * np.sin(slope) * np.cos(az - aspect)
hs = np.clip(hs, 0, 1)
img = (hs * 255).astype("uint8")
rgb = np.stack([img, img, img], -1)
rgb[~valid] = (40, 70, 120)
Image.fromarray(rgb).save("/tmp/keflavik_hillshade.png")
print("done", f"{time.time()-t0:.1f}s")
