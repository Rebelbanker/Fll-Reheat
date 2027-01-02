#!/usr/bin/env python3
"""Takes today's Nevada back to February 1986, between downloading and the build scripts that Iceland and Oslo also use.

  buildings  Las Vegas: only what stands on ground that was already built on in June 1986 (Landsat 5, nevada_built86.py). Pahrump and Mesquite, villages
             then, keep a fixed share. The giant resorts built on the Strip since 1989 are low sheds.
  roads      New streets go with their houses; the motorways I-215, I-11 and US 95's later parts go too. Tracks and through roads stay.
  airfields  The Overture dump in the form build_airfields.py reads, without runways that came later, with the first mock Soviet airfield at Tolicha Peak.

Usage: nevada_1986.py <raw_dir> <built86.tif> <out_dir>
"""
import json, math, sys, zlib
import numpy as np, pyarrow as pa, pyarrow.parquet as pq, rasterio, shapely
from pyproj import Transformer
raw, tif, out = sys.argv[1:4]
t = rasterio.open(tif); B = t.read(1); NOW = t.read(2)
to = Transformer.from_crs('EPSG:4326', t.crs, always_xy=True)


def old(lon, lat):
    """1 where the place was built on in 1986, 0 where it was desert, -1 outside the Las Vegas picture."""
    x, y = to.transform(lon, lat)
    c = np.floor((x - t.transform.c) / t.transform.a).astype(int); r = np.floor((y - t.transform.f) / t.transform.e).astype(int)
    ok = (r >= 0) & (c >= 0) & (r < t.height) & (c < t.width)
    v = np.full(len(x), -1); v[ok] = B[r[ok], c[ok]] > .5
    return v


km = lambda lon, lat, lo, la: np.hypot((lon - lo) * 89.8, (lat - la) * 111.2)
SHARE = [(-115.98, 36.21, 22, .12), (-114.07, 36.81, 9, .12), (-114.13, 36.78, 9, .12), (-114.44, 36.55, 12, .45)]  # Pahrump, Mesquite, Overton and Logandale
NEW_RESORTS = [(-115.1761, 36.0955, .35), (-115.1752, 36.0988, .3), (-115.1767, 36.0910, .5), (-115.1745, 36.1023, .3), (-115.1695, 36.1023, .45), (-115.1765, 36.1075, .55), (-115.1767, 36.1126, .45),
               (-115.1745, 36.1211, .4), (-115.1720, 36.1246, .3), (-115.1700, 36.1215, .4), (-115.1655, 36.1270, .45), (-115.1707, 36.1125, .25), (-115.1620, 36.1208, .25), (-115.1833, 36.0908, .35),
               (-115.1783, 36.1028, .25), (-115.1556, 36.1474, .25), (-115.1690, 36.1335, .35)]
b = pq.read_table(f'{raw}/buildings_raw.parquet')
g = shapely.from_wkb(b['geometry'].to_pylist()); c = shapely.centroid(g); lon, lat = shapely.get_x(c), shapely.get_y(c)
area = shapely.area(g) * 1e6 * 89.8 * 111.2
keep = (old(lon, lat) != 0) & (area > 28)
dice = np.array([zlib.crc32(i.encode()) % 1000 / 1000 for i in b['id'].to_pylist()])
for lo, la, r, s in SHARE: keep &= ~((km(lon, lat, lo, la) < r) & (dice > s))
h = np.array([v if v is not None else np.nan for v in b['height'].to_pylist()], float); fl = np.array([v or 0 for v in b['num_floors'].to_pylist()], float)
for lo, la, r in NEW_RESORTS:
    m = km(lon, lat, lo, la) < r
    h[m] = 7.0; fl[m] = 0
tall = (h > 116) | (fl > 34); keep &= ~tall
b = b.set_column(b.schema.get_field_index('height'), 'height', pa.array([None if np.isnan(v) else float(v) for v in h])).set_column(b.schema.get_field_index('num_floors'), 'num_floors', pa.array([int(v) or None for v in fl], pa.int32()))
b = b.filter(pa.array(keep)).rename_columns(['wkb' if n == 'geometry' else n for n in b.schema.names]); pq.write_table(b, f'{out}/buildings.parquet', compression='zstd')
print('buildings', len(keep), '->', b.num_rows, 'in Las Vegas', int((keep & (old(lon, lat) == 1)).sum()), 'taller than 1986:', int(tall.sum()))

r = pq.read_table(f'{raw}/roads_raw.parquet'); CL = {'motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'residential', 'unclassified', 'service', 'track', 'living_street'}
r = r.filter(pa.array([s == 'road' and k in CL for s, k in zip(r['subtype'].to_pylist(), r['class'].to_pylist())]))
g = shapely.from_wkb(r['geometry'].to_pylist()); m = shapely.line_interpolate_point(g, .5, normalized=True); lon, lat = shapely.get_x(m), shapely.get_y(m)
k = np.array(r['class'].to_pylist()); o = old(lon, lat); nm = [(n or {}).get('primary') or '' for n in r['names'].to_pylist()]
late = np.array([any(w in n for w in ('215', 'Beltway', 'I-11', 'Interstate 11', 'Boulder City Bypass')) for n in nm])
keep = ~late & ~((o == 0) & np.isin(k, ['residential', 'service', 'tertiary', 'living_street', 'unclassified']))
dice = np.array([zlib.crc32(i.encode()) % 1000 / 1000 for i in r['id'].to_pylist()])
for lo, la, rad, s in SHARE: keep &= ~((km(lon, lat, lo, la) < rad) & (dice > s) & np.isin(k, ['residential', 'service']))
r = r.filter(pa.array(keep)); S = lambda col: pa.array([json.dumps(v) if v else None for v in r[col].to_pylist()])
pq.write_table(pa.table({'id': r['id'], 'class': r['class'], 'subclass': r['subclass'], 'surface': S('road_surface'), 'flags': S('road_flags'), 'name': pa.array([(n or {}).get('primary') for n in r['names'].to_pylist()]), 'wkb': r['geometry']}), f'{out}/roads.parquet', compression='zstd')
print('roads', len(keep), '->', r.num_rows, 'late motorway pieces', int(late.sum()))

# ---- airfields
SKIP = {  # runways that are not there in February 1986, by (lat, lon) of their middle
    (36.0736, -115.1436): 'McCarran south parallel, 1991', (37.2331, -115.7923): "Groom Lake's present runway", (37.429, -116.8539): 'second mock airfield at Tolicha Peak, 2004',
    (37.2787, -115.8059): 'closed twin', (37.2669, -115.7951): 'twin line', (37.2671, -115.7954): 'lake bed', (37.2789, -115.8061): 'lake bed', (37.265, -115.7976): 'lake bed', (37.2646, -115.7977): 'lake bed', (37.5346, -116.4945): 'twin line'}
DROP = [(37.3676, -116.8300)]  # a road by the mock airfield that the map calls a runway
i = pq.read_table(f'{raw}/infra_raw.parquet').to_pylist(); dump = []
for o in i:
    g = shapely.from_wkb(o['geometry']); c = g.centroid
    if o['class'] == 'runway' and any(abs(c.y - la) < 2e-4 and abs(c.x - lo) < 2e-4 for la, lo in SKIP): continue
    if o['class'] == 'runway' and any(km(c.x, c.y, lo, la) < 1.2 for la, lo in DROP): continue
    tags = dict(o['source_tags'] or [])
    dump.append({'id': o['id'], 'subtype': o['subtype'], 'class': o['class'], 'name': (o['names'] or {}).get('primary'), 'surface': o['surface'], 'geom': shapely.to_geojson(g), 'tags': json.dumps(tags)})


def local(lat, lon, de, dn): return [lon + de / (111320 * math.cos(math.radians(lat))), lat + dn / 110990]


# Read off the Landsat picture of 13 June 1986 (30 m pixels, so about 15 m out): metres east and north of a reference point.
def strip(name, ref, width, surface, lat, lon, a, b):
    dump.append({'id': name, 'subtype': 'airport', 'class': 'runway', 'name': name, 'surface': surface, 'geom': json.dumps({'type': 'LineString', 'coordinates': [local(lat, lon, *a), local(lat, lon, *b)]}), 'tags': json.dumps({'ref': ref, 'width': str(width)})})
    m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
    dump.append({'id': name + '-field', 'subtype': 'airport', 'class': 'military_airport', 'name': name, 'surface': None, 'geom': json.dumps({'type': 'Point', 'coordinates': local(lat, lon, *m)}), 'tags': '{}'})


strip('Tolicha Peak mock airfield', '07/25', 55, 'gravel', 37.3628, -116.8278, (-1260, -198), (990, 90))
strip('Groom Lake', '14/32', 60, 'asphalt', 37.2331, -115.7923, (-1530, 1980), (72, -1710))
json.dump(dump, open(f'{out}/infra.json', 'w')); print('airport pieces', len(i), '->', len(dump))
# The same pieces as OpenStreetMap elements for build_airfield_layouts.py
el = []
for o in i:
    g = shapely.from_wkb(o['geometry'])
    if o['class'] in ('taxiway', 'apron', 'taxilane'):
        tags = {**dict(o['source_tags'] or []), 'aeroway': 'taxiway' if o['class'] == 'taxilane' else o['class'], **({'surface': o['surface']} if o['surface'] else {})}
        for p in shapely.get_parts(g):
            ring = p.exterior if p.geom_type == 'Polygon' else p
            el.append({'type': 'way', 'id': len(el), 'tags': tags, 'geometry': [{'lat': y, 'lon': x} for x, y in ring.coords]})
json.dump({'elements': el}, open(f'{out}/aeroway-nevada.json', 'w'))
