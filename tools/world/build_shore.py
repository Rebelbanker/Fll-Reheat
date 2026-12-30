#!/usr/bin/env python3
"""Build the shoreline map: for every tile that touches the sea, how far each point is from the water's edge.

Why: the land mesh has one height post every 64 m (128, 256, 512 m further out), so deciding land or sea per post gives a ragged,
stair-stepped coast, while the satellite photo's coast is smooth. This map lets the pixel shader find the exact edge instead.

What is in it: a signed distance in metres on a 16 m grid, 801 x 801 posts per tile (posts sit on the same corners as the height
posts, so tiles share their edge posts and meet without a seam). Positive = in the sea, negative = on land, zero = the water's
edge. Stored as one byte, 1 m per step: byte = clamp(round(distance) + 60, 0, 255), so land reaches 60 m inland and the sea 195 m offshore.
Rows are delta-coded (each byte minus its left neighbour, wrapping) and zlib-compressed, like the height files.

What counts as sea: ground at or below 0 m, or no data, that connects to the open ocean. Inland gaps in the DEM (lakes, glacier
holes) that are not near the ocean stay land. (Ocean = the one giant no-data/zero region touching the edge of the DEM, grown
by 1.5 km so tidal lagoons and fjords next to the coast are included.)

Usage: python3 tools/world/build_shore.py <dem.tif> <world_dir>
Writes <world>/shore_cache/<tx>_<ty>.bin and <world>/shore_tiles.json. pack_world.py then bundles them into shore.js.
"""
import json
import os
import sys
import time

import numpy as np
import rasterio
from pyproj import Transformer
from rasterio.enums import Resampling as ReadResampling
from rasterio.transform import from_origin
from rasterio.warp import Resampling, reproject
from rasterio.windows import Window
from scipy import ndimage

sys.path.insert(0, os.path.dirname(__file__))
from common import LOCAL, TILE_M, tile_north, tile_west  # noqa: E402

SHORE_M = 16.0  # metres between distance posts
SHORE_CELLS = int(TILE_M / SHORE_M)  # 800
SHORE_POSTS = SHORE_CELLS + 1
MARGIN_M = 256.0  # computed beyond the tile so neighbours agree on the shared edge
MARGIN_PX = int(MARGIN_M / SHORE_M)
SHORE_OFFSET = 60  # byte value of distance 0
SHORE_NEAR_M = 150.0  # a tile is kept if the edge comes within this distance of any of its posts

dem_path, world = sys.argv[1], sys.argv[2]


def pack_shore(q: np.ndarray) -> bytes:
    import zlib

    d = q.copy()
    d[:, 1:] = (q[:, 1:].astype("int16") - q[:, :-1].astype("int16")).astype("uint8")
    return zlib.compress(d.tobytes(), 9)


def ocean_mask(ds, factor: int = 25):
    """Coarse (500 m) mask of the open ocean, grown by 3 cells, in the DEM's own grid shifted by `factor`."""
    a = ds.read(1, out_shape=(ds.height // factor, ds.width // factor), resampling=ReadResampling.nearest)
    nodata_mask = np.isclose(a, ds.nodata) if ds.nodata is not None else False
    water = nodata_mask | (a <= 0) | ~np.isfinite(a)
    lab, n = ndimage.label(water)
    border = set(np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]]))) - {0}
    ocean = np.isin(lab, list(border))
    grown = ndimage.binary_dilation(ocean, iterations=3)
    # Cell (i, j) of this mask covers DEM pixels [i*factor, (i+1)*factor).
    tf = ds.transform * ds.transform.scale(ds.width / a.shape[1], ds.height / a.shape[0])
    print(f"ocean mask {a.shape}, {int(ocean.sum())} ocean cells, {int(grown.sum())} after growing", flush=True)
    return grown.astype("uint8"), tf


def main() -> None:
    os.makedirs(f"{world}/shore_cache", exist_ok=True)
    land_tiles = json.load(open(f"{world}/terrain_tiles.json"))["tiles"].values()
    t0 = time.time()
    kept = {}
    with rasterio.open(dem_path) as ds:
        ocean, ocean_tf = ocean_mask(ds)
        to_isn = Transformer.from_crs(LOCAL, ds.crs, always_xy=True)
        nodata = ds.nodata
        n_done = 0
        for t in land_tiles:
            tx, ty = t["tx"], t["ty"]
            west, north = tile_west(tx), tile_north(ty)
            m = MARGIN_M + 400.0
            s = np.linspace(-m, TILE_M + m, 17)
            xs = np.concatenate([west + s, west + s, np.full_like(s, west - m), np.full_like(s, west + TILE_M + m)])
            ys = np.concatenate([np.full_like(s, north + m), np.full_like(s, north - TILE_M - m), north - s, north - s])
            px, py = to_isn.transform(xs, ys)
            r0, c0 = ds.index(px.min(), py.max())
            r1, c1 = ds.index(px.max(), py.min())
            r0, c0, r1, c1 = max(r0, 0), max(c0, 0), min(r1 + 1, ds.height), min(c1 + 1, ds.width)
            n = SHORE_POSTS + 2 * MARGIN_PX
            if r1 <= r0 or c1 <= c0:
                src = np.full((4, 4), np.nan, dtype="float32")
                tf = from_origin(px.min(), py.max(), 20.0, 20.0)
            else:
                win = Window(c0, r0, c1 - c0, r1 - r0)
                src = ds.read(1, window=win).astype("float32")
                nodata_mask = np.isclose(src, nodata) if nodata is not None else False
                src = np.where(nodata_mask | (src < -500) | ~np.isfinite(src), np.nan, src)
                tf = ds.window_transform(win)
            # Pixel (i, j) of the destination is centred on post (i - MARGIN_PX, j - MARGIN_PX) of the tile.
            dst_tf = from_origin(west - MARGIN_M - SHORE_M / 2, north + MARGIN_M + SHORE_M / 2, SHORE_M, SHORE_M)
            z = np.full((n, n), np.nan, dtype="float32")
            reproject(source=src, destination=z, src_transform=tf, src_crs=ds.crs, dst_transform=dst_tf, dst_crs=LOCAL,
                      resampling=Resampling.nearest, src_nodata=np.nan, dst_nodata=np.nan)
            near_ocean = np.zeros((n, n), dtype="uint8")
            reproject(source=ocean, destination=near_ocean, src_transform=ocean_tf, src_crs=ds.crs, dst_transform=dst_tf, dst_crs=LOCAL,
                      resampling=Resampling.nearest)
            sea = (np.isnan(z) | (z <= 0.0)) & (near_ocean > 0)
            if not sea.any():
                continue  # no sea in or near this tile
            # Tiny specks are noise at this resolution: a pond of sea inside land, or a rock of land inside the sea.
            lab, k = ndimage.label(sea)
            if k:
                size = ndimage.sum(sea, lab, range(1, k + 1))
                sea = sea & ~np.isin(lab, [i + 1 for i, v in enumerate(size) if v < 16])
            lab, k = ndimage.label(~sea)
            if k:
                size = ndimage.sum(~sea, lab, range(1, k + 1))
                sea = sea | np.isin(lab, [i + 1 for i, v in enumerate(size) if v < 6])
            if not sea.any():
                continue
            into_sea = ndimage.distance_transform_edt(sea)  # in sea pixels: distance to the nearest land pixel
            into_land = ndimage.distance_transform_edt(~sea)  # in land pixels: distance to the nearest sea pixel
            # Half a pixel back from each pixel centre puts the zero line between the last land post and the first sea post.
            sdf = np.where(sea, into_sea - 0.5, -(into_land - 0.5)).astype("float32") * SHORE_M
            sdf = ndimage.gaussian_filter(sdf, 1.0)  # takes the stair steps out of the edge
            sdf = sdf[MARGIN_PX : MARGIN_PX + SHORE_POSTS, MARGIN_PX : MARGIN_PX + SHORE_POSTS]
            q = np.clip(np.round(sdf) + SHORE_OFFSET, 0, 255).astype("uint8")
            if not (np.abs(sdf) < SHORE_NEAR_M).any():
                continue  # the edge never comes within reach of this tile
            blob = pack_shore(q)
            open(f"{world}/shore_cache/{tx}_{ty}.bin", "wb").write(blob)
            kept[f"{tx}_{ty}"] = {"tx": tx, "ty": ty, "bytes": len(blob), "seaFrac": round(float((sdf > 0).mean()), 3)}
            n_done += 1
            if n_done % 25 == 0:
                print(f"{n_done} tiles with a shoreline, {sum(v['bytes'] for v in kept.values()) / 1e6:.1f} MB, {time.time() - t0:.0f}s", flush=True)
    json.dump({"tiles": kept, "posts": SHORE_POSTS, "postM": SHORE_M, "offset": SHORE_OFFSET}, open(f"{world}/shore_tiles.json", "w"))
    print(f"done: {len(kept)} tiles with a shoreline, {sum(v['bytes'] for v in kept.values()) / 1e6:.1f} MB packed, {time.time() - t0:.0f}s")


if __name__ == "__main__":
    main()
