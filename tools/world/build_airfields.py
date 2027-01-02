"""Airfields for the whole of Iceland: every runway Overture Maps knows, as one JSON file per airfield in content/airfields/.

Sources
- Runway lines and airport outlines: Overture Maps Foundation, base theme, infrastructure type, release RELEASE (OpenStreetMap contributors and
  others), ODbL. The runway "ref" tag gives the numbers; length, width and surface come from the tags where they exist.
- Names, IATA codes, lighting flags and runway widths where OSM has none: OurAirports (public domain), airports.csv and runways.csv in --ourairports.
- Elevations: the world's own height tiles (SF2_WORLD_DIR), so a runway is levelled to the height the ground round it already has.

Run (from the project folder):
  SF2_WORLD_DIR=/path/to/world python3 tools/world/build_airfields.py --ourairports /path/to/ourairports [--dump infra.json] [--out content/airfields]

`--dump` is a cache of the Overture query (written when missing, read when present), so a rerun does not go back to the network.
Keflavik's existing hand-checked file (runway 10/28) is kept as it is; runways it lacks (01/19) are added to it.
"""
import argparse
import csv
import json
import math
import os
import re
import statistics
import sys
import unicodedata

import numpy as np
from shapely.geometry import Point, Polygon, shape
from shapely.ops import transform  # noqa: F401  (kept for older shapely)

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import common as C  # noqa: E402

PAVED = {"asphalt", "paved", "concrete", "bitumen", "asphalt;concrete", "concrete:plates"}
GRAVEL = {"gravel", "compacted", "dirt", "ground", "unpaved", "fine_gravel", "sand", "pebblestone", "earth", "grass_paver", "dirt/sand"}
GRASS = {"grass"}
DEFAULT_WIDTH = {"asphalt": 30.0, "gravel": 18.0, "grass": 20.0}
MIN_RUNWAY_M = 300.0
KEEP_EXISTING = C.KEEP_EXISTING_AIRFIELDS  # airfields whose existing file is kept (runways in it untouched; missing runways added)


def fetch(dump_path):
    if dump_path and os.path.exists(dump_path):
        return json.load(open(dump_path))
    import duck

    con = duck.connect()
    con.execute("INSTALL spatial; LOAD spatial;")
    src = f"s3://overturemaps-us-west-2/release/{duck.RELEASE}/theme=base/type=infrastructure/*"
    xmin, xmax, ymin, ymax = C.bbox_latlon(pad_deg=0.1)
    cur = con.execute(
        f"""SELECT id, subtype, class, names.primary AS name, surface, ST_AsGeoJSON(geometry) AS geom, to_json(source_tags) AS tags
            FROM read_parquet('{src}', hive_partitioning=1)
            WHERE bbox.xmin > {xmin} AND bbox.xmax < {xmax} AND bbox.ymin > {ymin} AND bbox.ymax < {ymax} AND subtype = 'airport'"""
    )
    cols = [d[0] for d in cur.description]
    rows = [dict(zip(cols, r)) for r in cur.fetchall()]
    if dump_path:
        json.dump(rows, open(dump_path, "w"))
    return rows


def slug(text):
    t = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", "-", t).strip("-") or "airfield"


class Dem:
    """Bilinear heights from the world's height tiles."""

    def __init__(self, world_dir):
        self.dir = world_dir
        self.tiles = {}
        self.missing = set()

    def tile(self, tx, ty):
        key = (tx, ty)
        if key not in self.tiles:
            h = C.load_tile_heights(self.dir, tx, ty) if self.dir else None
            self.tiles[key] = h
            if h is None:
                self.missing.add(key)
        return self.tiles[key]

    def height(self, x, y):
        tx = int(math.floor((x - C.X0) / C.TILE_M))
        ty = int(math.floor((C.Y1 - y) / C.TILE_M))
        h = self.tile(tx, ty)
        if h is None:
            return None
        col = min(max((x - C.tile_west(tx)) / C.POST_M, 0), C.POSTS - 1.0001)
        row = min(max((C.tile_north(ty) - y) / C.POST_M, 0), C.POSTS - 1.0001)
        c0, r0 = int(col), int(row)
        fc, fr = col - c0, row - r0
        top = h[r0, c0] * (1 - fc) + h[r0, c0 + 1] * fc
        bot = h[r0 + 1, c0] * (1 - fc) + h[r0 + 1, c0 + 1] * fc
        return float(top * (1 - fr) + bot * fr)


def bearing(a, b):
    return (math.degrees(math.atan2(b[0] - a[0], b[1] - a[1])) + 360) % 360


def circ(a, b):
    return abs((a - b + 180) % 360 - 180)


REF = re.compile(r"^\s*(\d{1,2})([LRC]?)\s*[/;-]\s*(\d{1,2})([LRC]?)\s*$")


def centreline(geom, fwd):
    """Two end points (local metres) and the width the outline implies (None for a line)."""
    g = transform(lambda lon, lat, z=None: fwd.transform(lon, lat), shape(geom))
    if g.geom_type == "LineString":
        pts = list(g.coords)
        best = max(((p, q) for p in pts for q in pts), key=lambda pq: math.dist(pq[0], pq[1]))
        return best[0], best[1], None
    if g.geom_type == "Polygon":
        rect = g.minimum_rotated_rectangle
        c = list(rect.exterior.coords)[:4]
        sides = [(math.dist(c[i], c[(i + 1) % 4]), i) for i in range(4)]
        long_len = max(s[0] for s in sides)
        short_len = min(s[0] for s in sides)
        # The two short sides' midpoints are the ends.
        shorts = [i for (l, i) in sides if abs(l - short_len) < 1e-6 or l < (long_len + short_len) / 2][:2]
        mids = [((c[i][0] + c[(i + 1) % 4][0]) / 2, (c[i][1] + c[(i + 1) % 4][1]) / 2) for i in shorts]
        return mids[0], mids[1], short_len
    return None


def reconcile(runways):
    """Where two runways of one airfield cross, their flat planes must be the same height there, or the ground has a step. The first runway in the
    list is the one that stays; each later one is lifted or lowered (both ends together) so the two planes meet at every crossing."""
    for i in range(1, len(runways)):
        ri = runways[i]
        (ax, ay), (bx, by) = [(e["xM"], e["yM"]) for e in ri["ends"]]
        za, zb = ri["ends"][0]["elevationM"], ri["ends"][1]["elevationM"]
        deltas = []
        for j in range(i):
            rj = runways[j]
            (cx, cy), (dx, dy) = [(e["xM"], e["yM"]) for e in rj["ends"]]
            zc, zd = rj["ends"][0]["elevationM"], rj["ends"][1]["elevationM"]
            den = (bx - ax) * (dy - cy) - (by - ay) * (dx - cx)
            if abs(den) < 1e-6:
                continue
            t = ((cx - ax) * (dy - cy) - (cy - ay) * (dx - cx)) / den
            u = ((cx - ax) * (by - ay) - (cy - ay) * (bx - ax)) / den
            if 0 <= t <= 1 and 0 <= u <= 1:
                deltas.append((zc + u * (zd - zc)) - (za + t * (zb - za)))
        if deltas:
            d = sum(deltas) / len(deltas)
            for e in ri["ends"]:
                e["elevationM"] = round(e["elevationM"] + d, 1)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="content/airfields")
    ap.add_argument("--dump", default=None)
    ap.add_argument("--ourairports", required=True)
    ap.add_argument("--country", default=None, help="ISO country filter for OurAirports (defaults to theater config or IS; '*' uses bbox)")
    ap.add_argument("--world-blob", default=None, help="Optional output path for packed <world>/airfields.js blob")
    args = ap.parse_args()

    fwd, back = C.from_latlon(), C.to_latlon()
    rows = fetch(args.dump)
    fallback_country = C.theater_config().get("airfieldFallback", {}).get("country", "IS")
    country_filter = args.country if args.country is not None else fallback_country
    xmin, xmax, ymin, ymax = C.bbox_latlon(pad_deg=0.5)
    oa_air = {}
    for r in csv.DictReader(open(os.path.join(args.ourairports, "airports.csv"), encoding="utf-8")):
        try:
            rlat, rlon = float(r["latitude_deg"]), float(r["longitude_deg"])
        except (TypeError, ValueError):
            continue
        in_box = (xmin <= rlon <= xmax) and (ymin <= rlat <= ymax)
        if country_filter == "*":
            if in_box:
                oa_air[r["ident"]] = r
        elif r["iso_country"] == country_filter or (os.environ.get("SF2_THEATER_JSON") and in_box):
            oa_air[r["ident"]] = r
    oa_run = {}
    for r in csv.DictReader(open(os.path.join(args.ourairports, "runways.csv"), encoding="utf-8")):
        if r["airport_ident"] in oa_air:
            oa_run.setdefault(r["airport_ident"], []).append(r)

    # ---- Airport outlines and points ----
    airports = []  # dicts: icao, name, iata, poly (local) or point (local)
    for o in rows:
        if o["class"] not in ("airport", "regional_airport", "international_airport", "military_airport", "airstrip"):
            continue
        tags = json.loads(o["tags"]) if o["tags"] else {}
        g = json.loads(o["geom"])
        shp = transform(lambda lon, lat, z=None: fwd.transform(lon, lat), shape(g))
        airports.append({"icao": tags.get("icao"), "iata": tags.get("iata"), "name": o["name"], "shape": shp, "class": o["class"], "ele": tags.get("ele")})

    # ---- Runways ----
    runways = []
    for o in rows:
        if o["class"] != "runway":
            continue
        tags = json.loads(o["tags"]) if o["tags"] else {}
        cl = centreline(json.loads(o["geom"]), fwd)
        if cl is None:
            continue
        a, b, outline_w = cl
        length = math.dist(a, b)
        if length < MIN_RUNWAY_M:
            continue  # a helipad, a threshold stub or a model-aircraft strip, not a runway
        runways.append({"a": a, "b": b, "len": length, "ref": tags.get("ref"), "surface": (o["surface"] or tags.get("surface") or "").lower() or None,
                        "width": float(tags["width"]) if tags.get("width", "").replace(".", "", 1).isdigit() else outline_w, "mid": ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)})

    # Magnetic variation: how far true bearing differs from the number on the runway, from runways that carry one.
    diffs = []
    for r in runways:
        m = REF.match(r["ref"] or "")
        if not m:
            continue
        n1 = int(m.group(1)) * 10
        brg = bearing(r["a"], r["b"])
        d = min(((brg - n1 + 180) % 360 - 180), ((brg + 180 - n1 + 180) % 360 - 180), key=abs)
        diffs.append(d)
    var = statistics.median(diffs) if diffs else -10.0
    print(f"{len(runways)} runway lines; the numbers on them differ from true bearing by a median of {var:.1f} degrees (variation)")

    def designators(r):
        brg = bearing(r["a"], r["b"])
        m = REF.match(r["ref"] or "")
        if m:
            n1, s1, n2, s2 = int(m.group(1)), m.group(2), int(m.group(3)), m.group(4)
            e1, e2 = f"{n1:02d}{s1}", f"{n2:02d}{s2}"
            # which end is e1: the one whose heading towards the other end matches n1 * 10 + variation
            err_ab = circ(brg, n1 * 10 + var)
            err_ba = circ((brg + 180) % 360, n1 * 10 + var)
            if err_ab <= err_ba:
                return (e1, e2, err_ab)
            return (e2, e1, err_ba)  # end a carries the second number
        mag = (brg - var) % 360
        n = round(mag / 10) % 36 or 36
        m2 = (n + 18 - 1) % 36 + 1
        return (f"{n:02d}", f"{m2:02d}", 0.0)

    # ---- Group runways by airport ----
    groups = {}  # key -> airport dict + runways
    unplaced = []
    for r in runways:
        p = Point(r["mid"])
        host = None
        for a in airports:
            if a["shape"].geom_type == "Polygon" and a["shape"].buffer(150).contains(p):
                host = a
                break
        if host is None:
            near = sorted(((a["shape"].distance(p), i) for i, a in enumerate(airports)), key=lambda t: t[0])
            if near and near[0][0] < 2500:
                host = airports[near[0][1]]
        if host is None:
            unplaced.append(r)
            continue
        key = host["icao"] or ("poly:" + host["name"] if host["name"] else f"pt:{round(host['shape'].centroid.x)}:{round(host['shape'].centroid.y)}")
        groups.setdefault(key, {"hosts": [], "runways": []})
        if host not in groups[key]["hosts"]:
            groups[key]["hosts"].append(host)
        groups[key]["runways"].append(r)
    # Runways outside any outline: cluster those within 2 km of each other into one airstrip.
    clusters = []
    for r in unplaced:
        for c in clusters:
            if any(math.dist(r["mid"], q["mid"]) < 2000 for q in c):
                c.append(r)
                break
        else:
            clusters.append([r])
    for c in clusters:
        mid = (sum(q["mid"][0] for q in c) / len(c), sum(q["mid"][1] for q in c) / len(c))
        groups[f"strip:{round(mid[0])}:{round(mid[1])}"] = {"hosts": [], "runways": c, "centre": mid}

    dem = Dem(os.environ.get("SF2_WORLD_DIR"))
    out_dir = args.out
    os.makedirs(out_dir, exist_ok=True)
    report = []
    all_docs = []
    # ICAO codes the map data already names are taken first, so a nameless strip cannot steal one.
    icao_pat = re.compile(r"^[A-Z]{2}[A-Z0-9]{2}$")
    id_prefix = (fallback_country or "is").lower()
    taken = {k for k in groups if icao_pat.fullmatch(k)}
    for key, grp in sorted(groups.items(), key=lambda kv: (0 if icao_pat.fullmatch(kv[0]) else 1, kv[0])):
        icao = key if icao_pat.fullmatch(key) else None
        hosts = grp["hosts"]
        centre = grp.get("centre") or (sum(q["mid"][0] for q in grp["runways"]) / len(grp["runways"]), sum(q["mid"][1] for q in grp["runways"]) / len(grp["runways"]))
        lon, lat = back.transform(*centre)
        if not icao:
            # No ICAO code in the map data: adopt the nearest OurAirports entry within 3 km that nothing else has taken.
            near = sorted(((math.dist(fwd.transform(float(a["longitude_deg"]), float(a["latitude_deg"])), centre), ident) for ident, a in oa_air.items() if ident not in taken))
            if near and near[0][0] < 3000:
                icao = near[0][1]
        if icao:
            taken.add(icao)
        oa = oa_air.get(icao) if icao else None
        fix = C.theater_config().get("airfieldNames", {}).get(icao or "")
        name = fix or (oa["name"] if oa else (hosts[0]["name"] if hosts and hosts[0]["name"] else None)) or "Airstrip"
        if not icao and not (hosts and hosts[0]["name"]):  # nameless strip with no OurAirports match
            # Name an unnamed strip after the nearest named airport.
            lon_scale = max(0.2, math.cos(math.radians(lat)))
            if oa_air:
                best = min(oa_air.values(), key=lambda a: (float(a["latitude_deg"]) - lat) ** 2 + ((float(a["longitude_deg"]) - lon) * lon_scale) ** 2)
                name = f"Airstrip near {best['municipality'] or best['name']}"
        fid = icao or (f"{id_prefix}-" + slug(name) + f"-{abs(round(lat * 100))}")
        iata = (oa["iata_code"] if oa and oa["iata_code"] else None) or next((h["iata"] for h in hosts if h["iata"]), None)
        rws = []
        used = set()
        for r in sorted(grp["runways"], key=lambda q: -q["len"]):
            e1, e2, err = designators(r)
            a, b = r["a"], r["b"]
            m = REF.match(r["ref"] or "")
            # `designators` gives the label of end a (the course from a towards b) and of end b, so the points and labels already agree.
            # Put the smaller number first.
            if int(e1[:2]) > int(e2[:2]):
                e1, e2, a, b = e2, e1, b, a
            rid = f"{e1}/{e2}"
            if rid in used:
                continue  # a duplicate line of the same runway
            used.add(rid)
            surf_raw = r["surface"]
            if surf_raw in PAVED:
                surface = "asphalt"
            elif surf_raw in GRAVEL:
                surface = "gravel"
            elif surf_raw in GRASS:
                surface = "grass"
            else:
                surface = "asphalt" if r["len"] >= 1200 else "gravel"
                surf_raw = (surf_raw or "unknown") + " (guessed from length)"
            oa_match = next((q for q in oa_run.get(icao, []) if {q["le_ident"], q["he_ident"]} == {e1, e2}), None) if icao else None
            width = r["width"] or (float(oa_match["width_ft"]) * 0.3048 if oa_match and oa_match["width_ft"] else DEFAULT_WIDTH[surface])
            width = max(15.0, round(width))
            lit = False if icao in C.theater_config().get("unlitAirfields", []) else (oa_match["lighted"] == "1") if oa_match else (surface == "asphalt" and r["len"] >= 1000)
            # Elevation: fit a straight line to the ground along the centreline (the sim levels the runway to a straight ramp).
            n = max(int(r["len"] // 20), 2)
            xs = [a[0] + (b[0] - a[0]) * k / n for k in range(n + 1)]
            ys = [a[1] + (b[1] - a[1]) * k / n for k in range(n + 1)]
            hs = [dem.height(x, y) for x, y in zip(xs, ys)]
            if any(h is None for h in hs):
                if dem.dir:
                    continue
                z0 = z1 = None
                flat = None
            else:
                t = np.linspace(0, 1, n + 1)
                coef = np.polyfit(t, np.array(hs), 1)
                z0, z1 = float(coef[1]), float(coef[0] + coef[1])
                flat = float(np.max(np.abs(np.array(hs) - (coef[0] * t + coef[1]))))
            ends = []
            for ident, p, z in ((e1, a, z0), (e2, b, z1)):
                lo, la = back.transform(*p)
                ends.append({"id": ident, "lat": round(la, 6), "lon": round(lo, 6), "xM": round(p[0], 1), "yM": round(p[1], 1), "elevationM": None if z is None else round(max(z, 0.0), 1)})
            rws.append({"id": rid, "widthM": width, "surface": surface, "lit": bool(lit), "lengthM": round(r["len"]), "ends": ends,
                        "_flat": flat, "_surf": surf_raw, "_err": err})
        if not rws:
            continue
        ele_vals = [e["elevationM"] for rr in rws for e in rr["ends"] if e["elevationM"] is not None]
        ref_ele = round(sum(ele_vals) / len(ele_vals), 1) if ele_vals else None
        lon0, lat0 = back.transform(*centre)
        frame_label = C.theater_config().get("title", "Keflavik")
        doc = {
            "schemaVersion": 1,
            "id": icao or fid,
            "name": name,
            **({"iata": iata} if iata else {}),
            "referencePoint": {"lat": round(lat0, 6), "lon": round(lon0, 6), "elevationM": ref_ele},
            "frame": f"local tangent plane at {C.ORIGIN_LAT:.4f}, {C.ORIGIN_LON:.4f} ({frame_label}, tools/world/common.py): x east, y north (true), z up, metres (the same as the world tiles)",
            "runways": [{k: v for k, v in rr.items() if not k.startswith("_")} for rr in rws],
            "notes": "Runway lines from OpenStreetMap through Overture Maps; elevations fitted to the world's height tiles along each runway. Present-day layout.",
            "sources": ["https://overturemaps.org (base theme, infrastructure; OpenStreetMap contributors, ODbL)", "https://ourairports.com (names and codes, public domain)"],
        }
        path = os.path.join(out_dir, f"{doc['id'].lower()}.json")
        if (icao in KEEP_EXISTING) and os.path.exists(path):
            old = json.load(open(path))
            have = {r["id"] for r in old["runways"]}
            added = [r for r in doc["runways"] if r["id"] not in have and not any(set(r["id"].split("/")) & set(h.split("/")) for h in have)]
            for r in old["runways"]:
                r.setdefault("lit", True)
                r.setdefault("lengthM", round(math.dist((r["ends"][0]["xM"], r["ends"][0]["yM"]), (r["ends"][1]["xM"], r["ends"][1]["yM"]))))
            old["runways"] += added
            reconcile(old["runways"])
            json.dump(old, open(path, "w"), indent=2, ensure_ascii=False)
            open(path, "a").write("\n")
            all_docs.append(old)
            report.append((doc["id"], name, f"kept existing, added {[r['id'] for r in added]}"))
            continue
        reconcile(doc["runways"])
        json.dump(doc, open(path, "w"), indent=2, ensure_ascii=False)
        open(path, "a").write("\n")
        all_docs.append(doc)
        for rr in rws:
            report.append((doc["id"], name, f"{rr['id']} {rr['lengthM']} x {rr['widthM']} m {rr['surface']} ({rr['_surf']}) lit={rr['lit']} ele {rr['ends'][0]['elevationM']}/{rr['ends'][1]['elevationM']} flat±{rr['_flat'] if rr['_flat'] is None else round(rr['_flat'],1)} refErr={rr['_err']:.0f}"))
    if args.world_blob:
        all_docs.sort(key=lambda d: d["id"])
        blob_bytes = json.dumps({"airfields": all_docs}, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
        os.makedirs(os.path.dirname(os.path.abspath(args.world_blob)), exist_ok=True)
        C.write_blob(args.world_blob, "airfields", blob_bytes)
        print(f"wrote {args.world_blob} ({len(all_docs)} airfields, {len(blob_bytes) / 1024:.1f} KB JSON)")
    for r in report:
        print(*r, sep=" | ")
    if dem.missing:
        print("NEED tiles:", " ".join(f"h_{tx}_{ty}.js" for tx, ty in sorted(dem.missing)))


if __name__ == "__main__":
    main()
