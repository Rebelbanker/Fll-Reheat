#!/usr/bin/env python3
"""Download every Overture Maps building in Iceland's bounding box to one local Parquet file (footprints as WKB).

Source: Overture Maps Foundation buildings theme, release 2026-10-21.0 (merges OpenStreetMap and other open sources).
Licence: ODbL for the OpenStreetMap-derived parts; see ATTRIBUTION.md.

Usage: python3 tools/world/fetch_buildings.py <out.parquet>
"""
import sys
import time

sys.path.insert(0, __file__.rsplit("/", 1)[0])
from duck import BUILDINGS, connect  # noqa: E402

out = sys.argv[1]
con = connect()
t0 = time.time()
where = "bbox.xmin > -25 AND bbox.xmax < -12.9 AND bbox.ymin > 63.2 AND bbox.ymax < 66.7 AND coalesce(is_underground, false) = false"
try:
    geom = "ST_AsWKB(geometry)"
    con.execute(f"SELECT {geom} FROM read_parquet('{BUILDINGS}', hive_partitioning=1) LIMIT 1")
except Exception as e:  # spatial functions may need the extension
    print("ST_AsWKB not in core, loading spatial:", str(e)[:120], flush=True)
    con.execute("INSTALL spatial; LOAD spatial;")
    geom = "ST_AsWKB(geometry)"
con.execute(f"""
COPY (
  SELECT id, height, num_floors, class, subtype, roof_shape, roof_color, facade_color, {geom} AS wkb
  FROM read_parquet('{BUILDINGS}', hive_partitioning=1) WHERE {where}
) TO '{out}' (FORMAT PARQUET, COMPRESSION ZSTD)
""")
n = con.execute(f"SELECT count(*) FROM read_parquet('{out}')").fetchone()[0]
print(f"{n} buildings written to {out} in {time.time() - t0:.0f}s", flush=True)
