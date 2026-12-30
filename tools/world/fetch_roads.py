#!/usr/bin/env python3
"""Download every Overture Maps road segment in Iceland's bounding box to one local Parquet file (lines as WKB).

Source: Overture Maps Foundation transportation theme, release 2026-10-21.0 (OpenStreetMap contributors and others), ODbL.
Footpaths, steps and cycle tracks are left out: from a jet they are invisible and there are tens of thousands of them.

Usage: python3 tools/world/fetch_roads.py <out.parquet>
"""
import sys
import time

sys.path.insert(0, __file__.rsplit("/", 1)[0])
from common import bbox_latlon  # noqa: E402
from duck import RELEASE, connect  # noqa: E402

SEGMENTS = f"s3://overturemaps-us-west-2/release/{RELEASE}/theme=transportation/type=segment/*"
out = sys.argv[1]
con = connect()
t0 = time.time()
try:
    con.execute("LOAD spatial")
except Exception:  # noqa: BLE001
    con.execute("INSTALL spatial; LOAD spatial;")
xmin, xmax, ymin, ymax = bbox_latlon()
where = (f"bbox.xmin > {xmin} AND bbox.xmax < {xmax} AND bbox.ymin > {ymin} AND bbox.ymax < {ymax} AND subtype = 'road' "
         "AND class IN ('motorway','trunk','primary','secondary','tertiary','residential','unclassified','service','track','living_street')")
cols = con.execute(f"DESCRIBE SELECT * FROM read_parquet('{SEGMENTS}', hive_partitioning=1) LIMIT 1").fetchall()
print([c[0] for c in cols], flush=True)
con.execute(f"""
COPY (
  SELECT id, class, subclass, road_surface::VARCHAR AS surface, road_flags::VARCHAR AS flags, names.primary AS name, ST_AsWKB(geometry) AS wkb
  FROM read_parquet('{SEGMENTS}', hive_partitioning=1) WHERE {where}
) TO '{out}' (FORMAT PARQUET, COMPRESSION ZSTD)
""")
n = con.execute(f"SELECT count(*) FROM read_parquet('{out}')").fetchone()[0]
print(f"{n} road segments written to {out} in {time.time() - t0:.0f}s", flush=True)
print(con.execute(f"SELECT class, count(*), count(surface) FROM read_parquet('{out}') GROUP BY 1 ORDER BY 2 DESC").fetchall())
print(con.execute(f"SELECT surface, count(*) FROM read_parquet('{out}') GROUP BY 1 ORDER BY 2 DESC LIMIT 8").fetchall())
