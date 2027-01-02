"""Packs the small always-loaded files of the world folder and checks the folder is complete.

    python3 tools/world/pack_world.py /path/to/world

Reads what the other tools in this folder wrote (terrain_tiles.json, buildings_tiles.json, shore_tiles.json, b/, ov_cache/, shore_cache/) and writes:
  index.js      the tile grid and numbers the game needs (a JSON blob, see src/world/grid.ts)
  ov.js         the 50 m-per-pixel overview photo of every land tile in one file: u32 header length, JSON header
                {"tiles": {"tx_ty": [offset, length]}}, then the WebP images back to back
  buildings.js  every building in the country: u32 count, then per tile u8 tx, u8 ty, u32 length, zlib bytes
  shore.js      the shoreline distance map of every tile that touches the sea (from build_shore.py, shore_cache/): same layout as ov.js
  roads.js      the road network cut into tiles (from build_roads.py, rd_cache/): same layout as ov.js
  lc/lc_<tx>_<ty>.js  one ground-cover map per tile (from build_landcover.py, lc_cache/), streamed like the detail photos
After this, b/, ov_cache/ and the .json files are not needed by the game and can be left out of the copy you hand out.
"""
import json
import os
import struct
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import (  # noqa: E402
    COARSE_CELLS, COARSE_M, H_OFFSET, H_STEP, IMG_BORDER, IMG_PX, ORIGIN_LAT, ORIGIN_LON, OV_PX, POST_M, POSTS, THEATER_ID, TILE_M, X0, Y1, NX, NY,
    read_blob, theater_config, write_blob,
)

TERRAIN_CREDIT = (
    "Terrain: IslandsDEM 20 m, National Land Survey of Iceland (Landmaelingar Islands), CC BY 4.0."
    if THEATER_ID == "iceland-1986"
    else "Terrain: Copernicus DEM GLO-30 (30 m), European Union / European Space Agency, Airbus Defence and Space."
)

CREDITS = theater_config().get("credits") or [
    "Satellite imagery: Sentinel-2 cloudless 2024 by EOX IT Services GmbH (https://s2maps.eu), contains modified Copernicus Sentinel data 2024, CC BY-NC-SA 4.0.",
    TERRAIN_CREDIT,
    "Buildings: Overture Maps Foundation buildings theme (OpenStreetMap contributors, Microsoft, Google Open Buildings and others), ODbL.",
    "Roads: Overture Maps Foundation transportation theme (OpenStreetMap contributors), ODbL.",
    "Ground cover: ESA WorldCover 10 m 2021 v200, CC BY 4.0 (c) ESA WorldCover project / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium.",
    "Forests: Copernicus High Resolution Layers Tree Cover Density and Dominant Leaf Type, Natural Science Institute of Iceland / National Land Survey of Iceland, free to use with attribution.",
]


def main(world: str) -> None:
    terrain = json.load(open(f"{world}/terrain_tiles.json"))["tiles"]
    bmeta = json.load(open(f"{world}/buildings_tiles.json"))
    tiles = {k: [v["min"], v["max"]] for k, v in terrain.items()}

    missing_h = [k for k in tiles if not os.path.exists(f"{world}/h/h_{k}.js")]
    missing_i = [k for k in tiles if not os.path.exists(f"{world}/i/i_{k}.js")]
    missing_ov = [k for k in tiles if not os.path.exists(f"{world}/ov_cache/{k}.webp")]
    for label, lost in (("height", missing_h), ("detail photo", missing_i), ("overview photo", missing_ov)):
        if lost:
            print(f"WARNING: {len(lost)} land tiles have no {label} file, e.g. {lost[:5]}")

    index = {
        "version": 1,
        "originLat": ORIGIN_LAT,
        "originLon": ORIGIN_LON,
        "tileM": TILE_M,
        "x0": X0,
        "y1": Y1,
        "nx": NX,
        "ny": NY,
        "postM": POST_M,
        "posts": POSTS,
        "coarseM": COARSE_M,
        "coarseCells": COARSE_CELLS,
        "hOffset": H_OFFSET,
        "hStep": H_STEP,
        "imgPx": IMG_PX,
        "imgBorder": IMG_BORDER,
        "ovPx": OV_PX,
        "tiles": tiles,
        "palette": bmeta["palette"],
        "credits": CREDITS,
    }
    if os.path.exists(f"{world}/apron.js"):
        index["apron"] = True  # land all round (nevada_surround.py), no sea
    n = write_blob(f"{world}/index.js", "index", json.dumps(index, separators=(",", ":")).encode())
    print(f"index.js     {n / 1024:8.1f} KB  ({len(tiles)} land tiles)")

    header, chunks, at = {}, [], 0
    for k in sorted(tiles, key=lambda s: tuple(map(int, s.split("_")))):
        p = f"{world}/ov_cache/{k}.webp"
        if not os.path.exists(p):
            continue
        data = open(p, "rb").read()
        header[k] = [at, len(data)]
        chunks.append(data)
        at += len(data)
    head = json.dumps({"tiles": header}, separators=(",", ":")).encode()
    n = write_blob(f"{world}/ov.js", "ov", struct.pack("<I", len(head)) + head + b"".join(chunks))
    print(f"ov.js        {n / 1048576:8.1f} MB  ({len(header)} overview photos)")

    parts, total = [], 0
    for k, v in sorted(bmeta["tiles"].items(), key=lambda kv: (kv[1]["tx"], kv[1]["ty"])):
        z = read_blob(f"{world}/b/b_{k}.js")
        parts.append(struct.pack("<BBI", v["tx"], v["ty"], len(z)) + z)
        total += v["n"]
    n = write_blob(f"{world}/buildings.js", "buildings", struct.pack("<I", len(parts)) + b"".join(parts))
    print(f"buildings.js {n / 1048576:8.1f} MB  ({total} buildings in {len(parts)} tiles)")

    if os.path.exists(f"{world}/shore_tiles.json"):
        shore = json.load(open(f"{world}/shore_tiles.json"))["tiles"]
        header, chunks, at = {}, [], 0
        for k in sorted(shore, key=lambda s: tuple(map(int, s.split("_")))):
            data = open(f"{world}/shore_cache/{k}.bin", "rb").read()
            header[k] = [at, len(data)]
            chunks.append(data)
            at += len(data)
        head = json.dumps({"tiles": header}, separators=(",", ":")).encode()
        n = write_blob(f"{world}/shore.js", "shore", struct.pack("<I", len(head)) + head + b"".join(chunks))
        print(f"shore.js     {n / 1048576:8.1f} MB  ({len(header)} tiles with a shoreline)")
    else:
        print("WARNING: no shore_tiles.json; run build_shore.py first or the coast will be drawn the old, jagged way")

    if os.path.exists(f"{world}/rd_tiles.json"):
        roads = json.load(open(f"{world}/rd_tiles.json"))["tiles"]
        header, chunks, at = {}, [], 0
        for k in sorted(roads, key=lambda s: tuple(map(int, s.split("_")))):
            data = open(f"{world}/rd_cache/{k}.bin", "rb").read()
            header[k] = [at, len(data)]
            chunks.append(data)
            at += len(data)
        head = json.dumps({"tiles": header}, separators=(",", ":")).encode()
        n = write_blob(f"{world}/roads.js", "roads", struct.pack("<I", len(head)) + head + b"".join(chunks))
        print(f"roads.js     {n / 1048576:8.1f} MB  ({len(header)} tiles with roads)")
    else:
        print("note: no rd_tiles.json; run build_roads.py to get real roads")

    if os.path.exists(f"{world}/lc_tiles.json"):
        lc = json.load(open(f"{world}/lc_tiles.json"))["tiles"]
        total = 0
        for k in lc:
            total += write_blob(f"{world}/lc/lc_{k}.js", f"lc_{k}", open(f"{world}/lc_cache/{k}.bin", "rb").read())
        print(f"lc/          {total / 1048576:8.1f} MB  ({len(lc)} ground-cover tiles)")
    else:
        print("note: no lc_tiles.json; run build_landcover.py to get ground detail and trees")

    sizes = {d: sum(os.path.getsize(f"{world}/{d}/{f}") for f in os.listdir(f"{world}/{d}")) for d in ("h", "i") if os.path.isdir(f"{world}/{d}")}
    print({d: f"{s / 1048576:.1f} MB" for d, s in sizes.items()})


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "world")
