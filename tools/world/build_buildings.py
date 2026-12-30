#!/usr/bin/env python3
"""Turn the Overture building footprints into compact per-tile files the game can draw as instanced boxes.

For each footprint: project to the local plane, fit the minimum rotated rectangle, shrink it so its area matches the real
footprint (an L-shape then reads as a smaller box, not an over-filled one), estimate a height, pick a colour, and put it in one
of four size classes. The size class is what the renderer uses to decide how far away a building is still worth drawing:
  class 0 (A): 5000 m2 and up (smelters, big sheds, stadiums)   class 1 (B): 800 - 5000 m2 (halls, apartment blocks)
  class 2 (C): 150 - 800 m2 (most houses)                       class 3 (D): under 150 m2 (garages, sheds, huts)

Heights: only 324 of 206,193 footprints carry a height, so nearly every height is ESTIMATED from class, floors and footprint.
Ground height under each building comes from the same 64 m height tiles the terrain mesh and the sim use, so they agree.

File per tile (zlib of struct-of-arrays, little endian): u32 count, then x u16, y u16, z u16, w u16, l u16, h u8, angle u8, colour u8,
flags u8, each as a column. x and y are 0.2 m steps from the tile's west edge and north edge (y grows southwards); z uses the
height tile's 5 cm steps; w and l are 0.25 m steps; h is 0.5 m steps; angle is the long side's direction in 256ths of 180 degrees
(0 = east, counter-clockwise); flags: bits 0-1 size class, bit 2 pitched roof.

Usage: python3 tools/world/build_buildings.py <buildings.parquet> <world_dir>
"""
import collections
import json
import math
import os
import sys
import zlib

import numpy as np
import pyarrow.parquet as pq
import shapely

sys.path.insert(0, os.path.dirname(__file__))
from common import (H_OFFSET, H_STEP, LOCAL, NX, NY, POST_M, POSTS, TILE_M, X0, Y1, from_latlon, load_tile_heights,  # noqa: E402
                    tile_north, tile_west, write_blob)

src, world = sys.argv[1], sys.argv[2]

# Overall tint per building (walls and roof share one colour at jet-flying distances). Index is stored in each record.
PALETTE = ["#c9c4ba", "#b8b4ac", "#a85a4e", "#4f6d93", "#5d7e62", "#d8d6d0", "#8c6a52", "#7a7d82", "#c4a45a", "#9a8f84",
           "#9aa0a5", "#b9bec2", "#6f7a85", "#8f6f5a", "#c6c9c3", "#5b6c7a",
           "#a03d34", "#c8c5be", "#7d7f80", "#6c5a4a",
           "#d6d2c8", "#bdb7a8", "#8f9aa5"]
HOUSE_CLASSES = {"residential", "detached", "house", "semidetached_house", "terrace", "bungalow", "cabin", "hut", "static_caravan", "farm"}
BLOCK_CLASSES = {"apartments", "dormitory", "hotel", "dormitory"}
FARM_CLASSES = {"barn", "stable", "cowshed", "farm_auxiliary", "sty", "greenhouse", "silo", "shed", "service", "carport", "garage", "garages", "garbage_shed", "boathouse"}
INDUSTRIAL = {"industrial", "warehouse", "hangar", "factory", "manufacture", "storage_tank", "transportation", "train_station", "parking", "hospital_industrial"}
COMMERCIAL = {"commercial", "retail", "office", "supermarket", "kiosk", "public", "civic", "government", "school", "university", "kindergarten", "hospital", "church", "cathedral", "chapel", "religious", "stadium", "sports_hall", "hotel"}


def estimate(cls, subtype, area, floors, height):
    """(height m, pitched roof?, palette group) with plain, stated rules. All of it is a guess except a given height."""
    if height and 2.0 <= height <= 150:
        return float(height), area < 300 and cls in HOUSE_CLASSES, None
    if floors and floors >= 1:
        return min(3.0 * floors + 1.5, 80.0), area < 300 and floors <= 2, None
    c = cls or ""
    if c in {"garage", "garages", "carport", "shed", "boathouse", "garbage_shed", "kiosk"}:
        return 3.0, area > 25, None
    if c in FARM_CLASSES:
        return 5.5, area < 400, None
    if c in BLOCK_CLASSES:
        return 10.5, False, None
    if c in INDUSTRIAL or (subtype == "industrial"):
        return (11.0 if area > 3000 else 8.5), False, None
    if c in COMMERCIAL or subtype in ("commercial", "education", "civic", "religious", "medical"):
        return (9.0 if area > 800 else 6.5), area < 250, None
    if c in HOUSE_CLASSES or subtype == "residential":
        return (3.5 if area < 25 else 6.0), True, None
    # no class at all (about two thirds of the data): guess from footprint size
    if area < 25:
        return 3.0, False, None
    if area < 60:
        return 3.5, True, None
    if area < 250:
        return 6.0, True, None
    if area < 800:
        return 7.5, False, None
    return 9.0, False, None


def palette_index(cls, subtype, area, rng_value):
    c = cls or ""
    if c in FARM_CLASSES or subtype in ("agricultural", "outbuilding"):
        return 16 + rng_value % 4
    if c in INDUSTRIAL or subtype == "industrial" or area > 2500:
        return 10 + rng_value % 6
    if subtype in ("education", "civic", "religious", "medical", "service", "entertainment") or c in COMMERCIAL:
        return 20 + rng_value % 3
    return rng_value % 10


table = pq.read_table(src)
n_all = table.num_rows
print(n_all, "footprints read", flush=True)
geoms = shapely.from_wkb(np.array(table.column("wkb").to_pylist(), dtype=object))
ids = np.array(table.column("id").to_pylist(), dtype=object)
cls_col = table.column("class").to_pylist()
sub_col = table.column("subtype").to_pylist()
h_col = table.column("height").to_pylist()
fl_col = table.column("num_floors").to_pylist()
roof_col = table.column("roof_shape").to_pylist()

# Multipolygons become one building per part.
parts, owner = shapely.get_parts(geoms, return_index=True)
print(len(parts), "polygons after splitting multipolygons", flush=True)

fwd = from_latlon()
local = shapely.transform(parts, lambda c: np.column_stack(fwd.transform(c[:, 0], c[:, 1])))
area = shapely.area(local)
ok = (area >= 6.0) & shapely.is_valid(local)
rect = shapely.minimum_rotated_rectangle(local)
rc = shapely.get_coordinates(rect).reshape(-1, 5, 2) if len(rect) else np.zeros((0, 5, 2))
e1 = rc[:, 1] - rc[:, 0]
e2 = rc[:, 2] - rc[:, 1]
len1 = np.hypot(e1[:, 0], e1[:, 1])
len2 = np.hypot(e2[:, 0], e2[:, 1])
long_first = len1 >= len2
L = np.where(long_first, len1, len2)
W = np.where(long_first, len2, len1)
dvec = np.where(long_first[:, None], e1, e2)
ang = np.mod(np.arctan2(dvec[:, 1], dvec[:, 0]), math.pi)
cx = (rc[:, 0, 0] + rc[:, 2, 0]) / 2
cy = (rc[:, 0, 1] + rc[:, 2, 1]) / 2
rect_area = np.maximum(L * W, 1e-6)
shrink = np.sqrt(np.clip(area / rect_area, 0.35, 1.0))
L = L * shrink
W = W * shrink
ok &= (L > 1.0) & (W > 1.0) & np.isfinite(cx) & np.isfinite(cy)

tx = np.floor((cx - X0) / TILE_M).astype(int)
ty = np.floor((Y1 - cy) / TILE_M).astype(int)
ok &= (tx >= 0) & (tx < NX) & (ty >= 0) & (ty < NY)
print(int(ok.sum()), "usable;", int((~ok).sum()), "dropped (too small, invalid or outside the grid)", flush=True)

by_tile = collections.defaultdict(list)
for i in np.flatnonzero(ok):
    by_tile[(int(tx[i]), int(ty[i]))].append(i)

stats = collections.Counter()
tiles_out = {}
total_bytes = 0
heights_seen = []
for (tix, tiy), idx in sorted(by_tile.items()):
    hmap = load_tile_heights(world, tix, tiy)
    if hmap is None:
        stats["dropped_offshore_tile"] += len(idx)
        continue
    idx = np.array(idx)
    west, north = tile_west(tix), tile_north(tiy)
    fx = np.clip((cx[idx] - west) / POST_M, 0, POSTS - 1.0001)
    fy = np.clip((north - cy[idx]) / POST_M, 0, POSTS - 1.0001)
    c0, r0 = np.floor(fx).astype(int), np.floor(fy).astype(int)
    ac, ar = fx - c0, fy - r0
    ground = (hmap[r0, c0] * (1 - ac) * (1 - ar) + hmap[r0, c0 + 1] * ac * (1 - ar) + hmap[r0 + 1, c0] * (1 - ac) * ar + hmap[r0 + 1, c0 + 1] * ac * ar)
    wet = ground <= 0.3
    stats["dropped_in_water"] += int(wet.sum())
    keep = ~wet
    idx, ground, fx_keep = idx[keep], ground[keep], None
    if len(idx) == 0:
        continue
    cols = {k: [] for k in ("x", "y", "z", "w", "l", "h", "a", "c", "f")}
    for j, i in enumerate(idx):
        o = int(owner[i])
        a_m2 = float(area[i])
        hh, pitched, _ = estimate(cls_col[o], sub_col[o], a_m2, fl_col[o], h_col[o])
        roof = roof_col[o]
        if roof == "flat":
            pitched = False
        elif roof in ("gabled", "hipped", "gambrel", "pyramidal", "skillion") and a_m2 < 400:
            pitched = True
        rv = zlib.crc32(str(ids[o]).encode()) & 0xFFFF
        size_class = 0 if a_m2 >= 5000 else 1 if a_m2 >= 800 else 2 if a_m2 >= 150 else 3
        stats[f"class{size_class}"] += 1
        heights_seen.append(hh)
        cols["x"].append(round((cx[i] - west) / 0.2))
        cols["y"].append(round((north - cy[i]) / 0.2))
        cols["z"].append(round((ground[j] + H_OFFSET) / H_STEP))
        cols["w"].append(min(round(W[i] / 0.25), 65535))
        cols["l"].append(min(round(L[i] / 0.25), 65535))
        cols["h"].append(min(round(hh / 0.5), 255))
        cols["a"].append(min(int(ang[i] / math.pi * 256), 255))
        cols["c"].append(palette_index(cls_col[o], sub_col[o], a_m2, rv))
        cols["f"].append(size_class | (4 if pitched else 0))
    n = len(cols["x"])
    # Sort by size class, then by a coarse spatial cell so neighbours sit together (better compression, cheaper batching).
    order = np.lexsort((np.array(cols["x"]) // 8000, np.array(cols["y"]) // 8000, np.array(cols["f"]) & 3))
    dt = {"x": "<u2", "y": "<u2", "z": "<u2", "w": "<u2", "l": "<u2", "h": "u1", "a": "u1", "c": "u1", "f": "u1"}
    body = np.uint32(n).tobytes() + b"".join(np.array(cols[k], dtype=dt[k])[order].tobytes() for k in ("x", "y", "z", "w", "l", "h", "a", "c", "f"))
    total_bytes += write_blob(f"{world}/b/b_{tix}_{tiy}.js", f"b_{tix}_{tiy}", zlib.compress(body, 9))
    tiles_out[f"{tix}_{tiy}"] = {"tx": tix, "ty": tiy, "n": n}
    stats["written"] += n

json.dump({"tiles": tiles_out, "palette": PALETTE}, open(f"{world}/buildings_tiles.json", "w"))
hs = np.array(heights_seen)
print("buildings written:", stats["written"], "in", len(tiles_out), "tiles,", f"{total_bytes / 1e6:.1f} MB as files")
print("size classes (A,B,C,D):", [stats[f"class{k}"] for k in range(4)])
print("dropped: in water", stats["dropped_in_water"], " offshore tiles", stats["dropped_offshore_tile"])
print("estimated heights m: min %.1f median %.1f mean %.1f p99 %.1f max %.1f" % (hs.min(), np.median(hs), hs.mean(), np.percentile(hs, 99), hs.max()))
busiest = sorted(tiles_out.values(), key=lambda t: -t["n"])[:5]
print("busiest tiles:", [(t["tx"], t["ty"], t["n"]) for t in busiest])
