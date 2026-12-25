#!/usr/bin/env python3
"""Finds the river bridges on the campaign's two march routes and writes src/campaign/bridgeSites.ts.

  python3 tools/world/bridge_sites.py <work folder> [--release 2026-12-16.0]

Bridges and rivers come from Overture Maps (OpenStreetMap data, ODbL). The first run downloads them into the work folder (a few minutes), later runs
reuse them. Run it again when src/campaign/routes.ts changes, because each end of a bridge is put on the route. Needs pyarrow, shapely, pyproj, numpy.
"""
import argparse
import json
import re
import unicodedata
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import shapely
from pyproj import Transformer
from shapely import STRtree
from shapely.ops import substring

REPO = Path(__file__).resolve().parents[2]
BOX = (-24.7, -13.2, 63.2, 66.7)  # west, east, south, north
ROAD_CLASSES = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified']
MIN_LENGTH_M = 29
SPELLING = {'Midfjardará': 'Miðfjarðará', 'Staðarðá': 'Staðará'}
# Crossings whose river has no name in the data, by route and kilometre along it.
UNNAMED = {('SOUTH_ROUTE', 74): 'Jökulsá (Jökulsárlón)', ('NORTH_ROUTE', 213): 'Skjálfandafljót west channel',
           ('NORTH_ROUTE', 593): 'Hvítá east channel', ('SOUTH_ROUTE', 164): 'Skeiðarársandur stream'}
# Ölfusá's "second deck" in the data is its footpath.
NOT_TWIN = {'olfusa'}


def fetch(release: str, theme: str, columns: list[str], keep) -> list[dict]:
    """Rows of one Overture theme in the box, reading only the row groups that touch it."""
    import pyarrow.compute as pc
    import pyarrow.fs as fs
    import pyarrow.parquet as pq
    s3 = fs.S3FileSystem(anonymous=True, region='us-west-2')
    folder = f'overturemaps-us-west-2/release/{release}/{theme}'
    files = [f.path for f in s3.get_file_info(fs.FileSelector(folder)) if f.path.endswith('.parquet')]
    west, east, south, north = BOX

    def scan(path: str) -> list[dict]:
        f = pq.ParquetFile(s3.open_input_file(path))
        md = f.metadata
        col = {md.schema.column(i).path: i for i in range(md.num_columns)}
        out = []
        for g in range(md.num_row_groups):
            s = {n: md.row_group(g).column(col['bbox.' + n]).statistics for n in ('xmin', 'xmax', 'ymin', 'ymax')}
            if not (s['xmin'].min < east and s['xmax'].max > west and s['ymin'].min < north and s['ymax'].max > south):
                continue
            t = f.read_row_group(g, columns=[*columns, 'geometry', 'bbox'])
            bb = t['bbox'].combine_chunks()
            inside = pc.and_(pc.and_(pc.less(bb.field('xmin'), east), pc.greater(bb.field('xmax'), west)),
                             pc.and_(pc.less(bb.field('ymin'), north), pc.greater(bb.field('ymax'), south)))
            out += [row for r in t.filter(inside).to_pylist() if (row := keep(r))]
        return out

    with ThreadPoolExecutor(12) as ex:
        return [r for rows in ex.map(scan, files) for r in rows]


def keep_bridge(r: dict) -> dict | None:
    flags = [x for x in (r['road_flags'] or []) if 'is_bridge' in (x['values'] or [])]
    if r['subtype'] != 'road' or r['class'] not in ROAD_CLASSES or not flags:
        return None
    return {'spans': [x.get('between') for x in flags], 'wkb': r['geometry'].hex()}


def keep_water(r: dict) -> dict | None:
    return None if r['subtype'] == 'ocean' else {'name': (r['names'] or {}).get('primary'), 'wkb': r['geometry'].hex()}


def cached(path: Path, load) -> list[dict]:
    if not path.exists():
        path.write_text(json.dumps(load()))
    return json.loads(path.read_text())


def slug(name: str) -> str:
    n = name.lower().replace('ð', 'd').replace('þ', 'th').replace('æ', 'ae').replace('ö', 'o')
    n = ''.join(ch for ch in unicodedata.normalize('NFD', n) if not unicodedata.combining(ch))
    return re.sub(r'[^a-z0-9]+', '-', n).strip('-')


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument('work', type=Path)
    ap.add_argument('--release', default='2026-12-16.0')
    ap.add_argument('--out', type=Path, default=REPO / 'src/campaign/bridgeSites.ts')
    a = ap.parse_args()
    a.work.mkdir(parents=True, exist_ok=True)
    roads = cached(a.work / 'iceland.json', lambda: fetch(a.release, 'theme=transportation/type=segment', ['class', 'subtype', 'road_flags'], keep_bridge))
    water = cached(a.work / 'water.json', lambda: fetch(a.release, 'theme=base/type=water', ['subtype', 'names'], keep_water))

    # The game's own metres: east and north of Keflavik's runway.
    to_m = Transformer.from_crs('EPSG:4326', '+proj=aeqd +lat_0=63.985 +lon_0=-22.6056 +datum=WGS84 +units=m', always_xy=True)

    def geom(wkb: str):
        g = shapely.from_wkb(bytes.fromhex(wkb))
        c = shapely.get_coordinates(g)
        return shapely.set_coordinates(g, np.c_[to_m.transform(c[:, 0], c[:, 1])])

    rivers = STRtree([geom(w['wkb']) for w in water])
    decks = []
    for r in roads:
        line = geom(r['wkb'])
        decks += [substring(line, *(s or (0, 1)), normalized=True) for s in r['spans']]

    src = (REPO / 'src/campaign/routes.ts').read_text()
    sites: list[dict] = []
    ids: set[str] = set()
    for route in ('NORTH_ROUTE', 'SOUTH_ROUTE'):
        body = re.search(rf'{route}\b[^=]*=\s*\[(.*?)\n\]', src, re.S).group(1)
        path = shapely.LineString([(float(x), float(y)) for x, y in re.findall(r'x: (-?[\d.]+), y: (-?[\d.]+)', body)])
        found = []
        for g in decks:
            off = path.distance(g.interpolate(.5, normalized=True))
            if off > 20 or g.length < 25:
                continue
            s0, s1 = sorted(path.project(shapely.Point(g.coords[k])) for k in (0, -1))
            hits = [water[i] for i in rivers.query(g.buffer(4), predicate='intersects')]
            # Runs along the route rather than across it, and over water rather than another road.
            if hits and abs((s1 - s0) - g.length) <= max(12, .35 * g.length):
                found.append({'a': s0, 'b': s1, 'g': g, 'off': off, 'names': [w['name'] for w in hits if w['name']]})
        found.sort(key=lambda o: o['a'])
        used: set[int] = set()
        for i, o in enumerate(found):
            if i in used:
                continue
            group = [j for j, p in enumerate(found) if abs((p['a'] + p['b']) - (o['a'] + o['b'])) < 40]
            used |= set(group)
            m = found[min(group, key=lambda j: found[j]['off'])]
            if m['b'] - m['a'] < MIN_LENGTH_M:
                continue
            p, q = path.interpolate(m['a']), path.interpolate(m['b'])
            if any(abs(s['x1'] - p.x) + abs(s['y1'] - p.y) < 60 for s in sites):
                continue
            name = UNNAMED.get((route, int(m['a'] / 1000))) or next((SPELLING.get(n, n) for n in m['names']), None)
            if not name:
                raise SystemExit(f'No river name for the bridge at km {m["a"] / 1000:.1f} of {route}: add it to UNNAMED')
            base = uid = slug(name)
            k = 2
            while uid in ids:
                uid, k = f'{base}-{k}', k + 1
            ids.add(uid)
            twin = 0
            others = [found[j]['g'] for j in group if found[j] is not m]
            if others and uid not in NOT_TWIN:
                t, c = (g.interpolate(.5, normalized=True) for g in (others[0], m['g']))
                dx, dy = q.x - p.x, q.y - p.y
                twin = round(((t.x - c.x) * dy - (t.y - c.y) * dx) / (dx * dx + dy * dy) ** .5)
            sites.append({'id': uid, 'river': name, 'x1': p.x, 'y1': p.y, 'x2': q.x, 'y2': q.y, 'twin': twin})

    rows = ''.join(
        f"  {{ id: '{s['id']}', river: '{s['river']}', x1: {s['x1']:.1f}, y1: {s['y1']:.1f}, x2: {s['x2']:.1f}, y2: {s['y2']:.1f}"
        + (f", twinOffsetM: {s['twin']}" if s['twin'] else '') + ' },\n' for s in sites)
    head = a.out.read_text().split('BridgeSite> = [\n')[0] if a.out.exists() else (REPO / 'src/campaign/bridgeSites.ts').read_text().split('BridgeSite> = [\n')[0]
    a.out.write_text(head + 'BridgeSite> = [\n' + rows + '];\n')
    print(f'{len(sites)} bridges written to {a.out}')


if __name__ == '__main__':
    main()
