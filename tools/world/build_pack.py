#!/usr/bin/env python3
"""Build a complete Strike Fighters 2 Modern scenery pack from a single theater JSON manifest.

Usage:
  python3 tools/world/build_pack.py packs/oslo-1986/theater.json [--force] [--skip-detail]
"""
from __future__ import annotations

import argparse
import json
import math
import os
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request

WORLD_TOOLS_DIR = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.abspath(os.path.join(WORLD_TOOLS_DIR, "..", ".."))


def run_step(label: str, cmd: list[str], env: dict[str, str]) -> None:
    print(f"\n=== [{label}] {' '.join(cmd)} ===", flush=True)
    subprocess.run(cmd, env=env, cwd=REPO_ROOT, check=True)


def _ssl_context():
    try:
        import certifi
        return __import__("ssl").create_default_context(cafile=certifi.where())
    except Exception:
        return None


def download_if_missing(url: str, dest: str) -> bool:
    if os.path.exists(dest) and os.path.getsize(dest) > 512:
        return True
    os.makedirs(os.path.dirname(os.path.abspath(dest)), exist_ok=True)
    req = urllib.request.Request(url, headers={"User-Agent": "sf2-modern-world-builder/1.0"})
    ctx = _ssl_context()
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=120, context=ctx) as resp:
                tmp = dest + ".part"
                with open(tmp, "wb") as f:
                    while True:
                        chunk = resp.read(1024 * 256)
                        if not chunk:
                            break
                        f.write(chunk)
                os.replace(tmp, dest)
            return True
        except urllib.error.HTTPError as e:
            if e.code in (403, 404):
                return False
            if attempt == 2:
                raise
        except Exception:  # noqa: BLE001
            if attempt == 2:
                raise
        time.sleep(1.5 * (attempt + 1))
    return False


def ensure_worldcover(bbox: tuple[float, float, float, float], wc_dir: str) -> int:
    """Download public ESA WorldCover 2021 v200 3x3 deg tiles intersecting `bbox`."""
    xmin, xmax, ymin, ymax = bbox
    lat_start = int(math.floor(ymin / 3.0) * 3)
    lat_end = int(math.floor(ymax / 3.0) * 3)
    lon_start = int(math.floor(xmin / 3.0) * 3)
    lon_end = int(math.floor(xmax / 3.0) * 3)
    count = 0
    for la in range(lat_start, lat_end + 1, 3):
        ns = f"N{la:02d}" if la >= 0 else f"S{abs(la):02d}"
        for lo in range(lon_start, lon_end + 1, 3):
            ew = f"E{lo:03d}" if lo >= 0 else f"W{abs(lo):03d}"
            fname = f"ESA_WorldCover_10m_2021_v200_{ns}{ew}_Map.tif"
            url = f"https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/{fname}"
            dest = os.path.join(wc_dir, fname)
            if download_if_missing(url, dest):
                count += 1
    print(f"WorldCover tiles ready in {wc_dir}: {count}", flush=True)
    return count


def ensure_ourairports(oa_dir: str) -> None:
    base = "https://davidmegginson.github.io/ourairports-data"
    for name in ("airports.csv", "runways.csv"):
        ok = download_if_missing(f"{base}/{name}", os.path.join(oa_dir, name))
        if not ok:
            raise RuntimeError(f"Failed to download OurAirports {name}")


def link_or_copy_materials(world_dir: str) -> None:
    src_mat = os.path.join(REPO_ROOT, "world", "mat")
    dst_mat = os.path.join(world_dir, "mat")
    if os.path.exists(dst_mat) or not os.path.isdir(src_mat):
        return
    os.makedirs(dst_mat, exist_ok=True)
    for name in os.listdir(src_mat):
        if name.startswith("."):
            continue
        shutil.copy2(os.path.join(src_mat, name), os.path.join(dst_mat, name))
    print(f"Copied terrain material textures -> {dst_mat}", flush=True)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("theater_json", help="Path to theater.json (e.g. packs/oslo-1986/theater.json)")
    ap.add_argument("--force", action="store_true", help="Rebuild cached intermediate files")
    ap.add_argument("--detail", action="store_true", help="Also build 20 m detail normal tiles (d/)")
    ap.add_argument("--forest-dir", default="", help="Optional Copernicus HRL forest dir with grid.json")
    args = ap.parse_args()

    theater_path = os.path.abspath(args.theater_json)
    with open(theater_path, encoding="utf-8") as f:
        cfg = json.load(f)

    pack_dir = os.path.dirname(theater_path)
    world_rel = cfg.get("worldDir") or os.path.join(os.path.relpath(pack_dir, REPO_ROOT), "world")
    world_dir = os.path.abspath(os.path.join(REPO_ROOT, world_rel))
    cache_dir = os.path.join(world_dir, "_cache")
    os.makedirs(world_dir, exist_ok=True)
    os.makedirs(cache_dir, exist_ok=True)

    env = os.environ.copy()
    env["SF2_THEATER_JSON"] = theater_path
    env["SF2_WORLD_DIR"] = world_dir
    try:
        import certifi
        env.setdefault("SSL_CERT_FILE", certifi.where())
    except Exception:
        pass

    py = sys.executable
    bb = cfg.get("bboxLatLon")
    if bb:
        bbox = (float(bb["xmin"]), float(bb["xmax"]), float(bb["ymin"]), float(bb["ymax"]))
    else:
        lat, lon = float(cfg["origin"]["lat"]), float(cfg["origin"]["lon"])
        bbox = (lon - 2.0, lon + 2.0, lat - 1.5, lat + 1.5)

    # 1. Copernicus GLO-30 DEM
    dem_tif = os.path.join(cache_dir, "dem_glo30.tif")
    if args.force or not os.path.exists(dem_tif):
        run_step("1/9 fetch_dem_glo30", [py, os.path.join(WORLD_TOOLS_DIR, "fetch_dem_glo30.py"), dem_tif, os.path.join(cache_dir, "dem_tiles")], env)

    # 2. Terrain 64m + coarse.js + map_vectors.js
    if args.force or not os.path.exists(os.path.join(world_dir, "terrain_tiles.json")):
        run_step("2/9 build_terrain", [py, os.path.join(WORLD_TOOLS_DIR, "build_terrain.py"), dem_tif, world_dir], env)
    if args.force or not os.path.exists(os.path.join(world_dir, "map_vectors.js")):
        run_step("3/9 build_coastline", [py, os.path.join(WORLD_TOOLS_DIR, "build_coastline.py"), world_dir], env)
    if args.detail and (args.force or not os.path.exists(os.path.join(world_dir, "d", "detail_tiles.json"))):
        run_step("3b/9 build_detail", [py, os.path.join(WORLD_TOOLS_DIR, "build_detail.py"), dem_tif, world_dir, "--step", "20"], env)

    # 3. EOX Sentinel-2 imagery + overviews
    eox_cache = os.path.join(cache_dir, "eox")
    ov_dir = os.path.join(world_dir, "ov_cache")
    expected_tiles = len(json.load(open(os.path.join(world_dir, "terrain_tiles.json")))["tiles"])
    have_ov = len([f for f in os.listdir(ov_dir) if f.endswith(".webp")]) if os.path.isdir(ov_dir) else 0
    if args.force or have_ov < expected_tiles:
        run_step("4/9 fetch_eox", [py, os.path.join(WORLD_TOOLS_DIR, "fetch_eox.py"), world_dir, eox_cache], env)
        run_step("4b/9 build_imagery", [py, os.path.join(WORLD_TOOLS_DIR, "build_imagery.py"), world_dir, eox_cache], env)

    # 4. Overture buildings
    bldg_pq = os.path.join(cache_dir, "buildings.parquet")
    if args.force or not os.path.exists(bldg_pq):
        run_step("5/9 fetch_buildings", [py, os.path.join(WORLD_TOOLS_DIR, "fetch_buildings.py"), bldg_pq], env)
    if args.force or not os.path.exists(os.path.join(world_dir, "buildings_tiles.json")):
        run_step("5b/9 build_buildings", [py, os.path.join(WORLD_TOOLS_DIR, "build_buildings.py"), bldg_pq, world_dir], env)

    # 5. Overture roads
    roads_pq = os.path.join(cache_dir, "roads.parquet")
    if args.force or not os.path.exists(roads_pq):
        run_step("6/9 fetch_roads", [py, os.path.join(WORLD_TOOLS_DIR, "fetch_roads.py"), roads_pq], env)
    if args.force or not os.path.exists(os.path.join(world_dir, "rd_tiles.json")):
        run_step("6b/9 build_roads", [py, os.path.join(WORLD_TOOLS_DIR, "build_roads.py"), roads_pq, world_dir], env)

    # 6. Shoreline distance fields
    if args.force or not os.path.exists(os.path.join(world_dir, "shore_tiles.json")):
        run_step("7/9 build_shore", [py, os.path.join(WORLD_TOOLS_DIR, "build_shore.py"), dem_tif, world_dir], env)

    # 7. ESA WorldCover 10m + canopy density
    wc_dir = os.path.join(cache_dir, "wc")
    ensure_worldcover(bbox, wc_dir)
    if args.force or not os.path.exists(os.path.join(world_dir, "lc_tiles.json")):
        run_step("8/9 build_landcover", [py, os.path.join(WORLD_TOOLS_DIR, "build_landcover.py"), wc_dir, args.forest_dir, world_dir], env)

    # 8. Airfields (OurAirports + Overture infrastructure) -> airfields.js
    oa_dir = os.path.join(cache_dir, "ourairports")
    ensure_ourairports(oa_dir)
    airfields_dir = os.path.join(pack_dir, "airfields")
    infra_dump = os.path.join(cache_dir, "infra.json")
    airfields_blob = os.path.join(world_dir, "airfields.js")
    if args.force or not os.path.exists(airfields_blob):
        run_step(
            "9/9 build_airfields",
            [
                py,
                os.path.join(WORLD_TOOLS_DIR, "build_airfields.py"),
                "--ourairports",
                oa_dir,
                "--dump",
                infra_dump,
                "--out",
                airfields_dir,
                "--world-blob",
                airfields_blob,
            ],
            env,
        )

    # 9. Pack final JS blobs (index.js, ov.js, buildings.js, shore.js, roads.js, lc/), build LOS grid & copy PBR materials
    run_step("pack_world", [py, os.path.join(WORLD_TOOLS_DIR, "pack_world.py"), world_dir], env)
    if args.force or not os.path.exists(os.path.join(world_dir, "coarsemax.js")):
        run_step("build_los_grid", [py, os.path.join(WORLD_TOOLS_DIR, "build_los_grid.py"), world_dir], env)
    link_or_copy_materials(world_dir)
    print(f"\nPack build complete -> {world_dir}", flush=True)


if __name__ == "__main__":
    main()
