"""Taxiways, aprons, stands and airport buildings for every airfield, as one JSON file each in content/airfield-layouts/.

Sources
- OpenStreetMap (ODbL), through Overpass: today's taxiways, aprons, hangars and terminals. Used as they are for the small airfields, whose ramps were already
  in the same places on the photos of the 1980s.
- Aerial photos of the Natural Science Institute of Iceland (natt.is, CC BY 4.0) from 1985 and 1986: Keflavik and Reykjavik are drawn from these by hand (HAND below), because
  today's Keflavik is a different airport from the NATO base of March 1986.
Runways stay where content/airfields has them: today's position, the one the ground photo and the height data show.

Usage: SF2_WORLD_DIR=world python3 tools/world/build_airfield_layouts.py --osm <folder with aeroway-iceland.json> [--out content/airfield-layouts]
"""
import argparse
import base64
import glob
import json
import math
import os
import re
import struct
import zlib

import numpy as np
from pyproj import Transformer
from shapely.geometry import LineString, MultiPolygon, Point, Polygon, box
from shapely.ops import unary_union

from common import LOCAL, WORLD_DIR, X0, Y1

LL = Transformer.from_crs("EPSG:4326", LOCAL, always_xy=True)
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..")

# ---------------------------------------------------------------- hand-drawn airfields (metres east and north of the map origin)

HAND = {
    "BIKF": {
        "photo": "natt.is aerial photos of 27 August 1985 and 2 September 1986",
        # name, width, surface, points. Old strips are the closed wartime runways, still paved but not kept up.
        "taxiways": [
            ("W", 33, "asphalt", [(-2405, 395), (-2406, 30), (-2406, -30), (-2407, -560), (-2408, -1050), (-2424, -1150), (-2530, -1290), (-2650, -1410), (-2700, -1500), (-2711, -1575), (-2682, -1650), (-2620, -1697), (-2540, -1719), (-2460, -1716), (-2400, -1692), (-2190, -1535), (-2000, -1370), (-1830, -1218), (-1725, -1140)]),
            ("N", 28, "asphalt", [(-2405, 395), (-1160, 395), (-245, 395), (-238, 420), (-238, 730), (-215, 750), (-30, 750)]),
            ("N2", 20, "asphalt", [(-1165, 390), (-1235, 60), (-1235, 32)]),
            ("S", 38, "asphalt", [(-2407, -545), (-2200, -605), (-2000, -660), (-1800, -712), (-1600, -772), (-980, -934), (-30, -1192), (55, -1240), (300, -1340), (572, -1440), (676, -1475)]),
            ("D", 45, "asphalt", [(-960, -930), (-32, -42)]),
            ("E", 30, "asphalt", [(5, 762), (235, 764), (505, 515), (582, 400), (616, 260), (622, 32), (622, -30), (655, -100), (745, -312)]),
            ("Q", 40, "asphalt", [(-1950, -30), (-2030, -72), (-2110, -135), (-2185, -215), (-2225, -290)]),
            ("Q2", 34, "asphalt", [(-2390, -322), (-2280, -335)]),
            ("PW", 23, "concrete", [(-2405, -845), (-2100, -940)]),
            ("PE", 32, "asphalt", [(-1615, -780), (-1662, -920), (-1690, -1050)]),
            ("PS", 28, "asphalt", [(-1725, -1130), (-1815, -1208)]),
            # Shelter area
            ("H1", 18, "asphalt", [(-2410, -372), (-2530, -385), (-2650, -395), (-2740, -405), (-2800, -440), (-2822, -500), (-2805, -548), (-2760, -585), (-2680, -596), (-2560, -596), (-2410, -580)]),
            ("H2", 14, "asphalt", [(-2822, -440), (-2890, -452), (-2950, -492), (-2970, -580), (-2970, -680), (-2930, -740), (-2850, -775), (-2770, -765), (-2700, -715), (-2625, -632), (-2610, -600)]),
        ],
        "strips": [
            (62, [(-222, 515), (262, 36)]),
            (50, [(71, 69), (514, 504)]),
        ],
        "aprons": [
            ("concrete", [(724, -310), (1168, -312), (1168, -316), (1234, -316), (1236, -412), (1264, -432), (1264, -628), (940, -628), (916, -684), (850, -542), (712, -872), (706, -900), (684, -952), (640, -1050), (584, -1224), (580, -1312), (548, -1388), (508, -1404), (320, -1328), (316, -1296), (352, -1192), (352, -936), (388, -908), (488, -952), (500, -1000), (596, -1016), (640, -968), (626, -925), (652, -852), (800, -500)]),
            ("asphalt", [(850, -542), (880, -612), (916, -684), (904, -816), (852, -968), (780, -1152), (724, -1288), (648, -1468), (572, -1435), (548, -1388), (580, -1312), (584, -1224), (640, -1050), (712, -872)]),
            ("concrete", [(-2065, -825), (-1660, -940), (-1715, -1145), (-2120, -1030)]),
            # The alert hangar: asphalt behind, concrete in front of the doors and under the three jets on its east side.
            ("asphalt", [(-2200, -210), (-2160, -250), (-2160, -300), (-2140, -302), (-2145, -345), (-2270, -335), (-2285, -372), (-2385, -345), (-2385, -278), (-2300, -297), (-2255, -255)]),
            ("concrete", [(-2285, -372), (-2272, -315), (-2145, -345), (-2135, -310), (-2032, -337), (-2048, -395), (-2145, -370), (-2192, -398)]),
        ],
        # Hardstands beside the north taxiway: centre, half size along x and y, and the stub to the taxiway.
        "hardstands": [
            (x, y, 23, 20) for x, y in ((-2264, 474), (-2195, 538), (-2204, 314), (-1610, 474), (-1556, 538), (-1595, 275), (-956, 470), (-1010, 314), (-935, 275), (-380, 530), (-380, 314), (-290, 275))
        ],
        # The striped pads beside the runway ends: centre, size, angle.
        "runups": [(138, 821, 109, 102, 0), (655, 405, 100, 84, 15), (-2497, -130, 118, 108, 0), (828, -126, 140, 108, -8)],
        # Hot cargo and dispersal pads round the south-west loop: pad centre, where the stub leaves the taxiway.
        "pads": [((-2338, -1112), (-2410, -1112)), ((-2557, -1237), (-2517, -1282)), ((-2610, -1482), (-2660, -1440)), ((-2715, -1710), (-2677, -1665)), ((-2475, -1788), (-2487, -1722)), ((-2370, -1560), (-2332, -1612)), ((-2122, -1538), (-2152, -1498)), ((-2040, -1302), (-2003, -1345)), ((-1790, -1280), (-1828, -1235))],
        # The 13 shelters: centre, and the compass bearing their doors face.
        "shelters": [(-2651, -337, 176), (-2550, -323, 176), (-2822, -390, 128), (-2585, -438, 4), (-2755, -500, 276), (-2916, -530, 285), (-2632, -545, 187), (-2812, -606, 40), (-2722, -647, 352), (-2562, -655, 356), (-2916, -657, 268), (-2955, -798, 25), (-2805, -835, 356)],
        "buildings": [
            # kind, x, y, length, width, height, bearing of the long side, colours, side the doors are on (compass)
            {"kind": "hangar", "x": -2225, "y": -337, "len": 95, "wid": 32, "h": 11, "brg": 105, "wall": "#7b5a4c", "roof": "#8d7468", "doors": 195, "bays": 4},
            {"kind": "hangar", "x": 1103, "y": -530, "len": 168, "wid": 85, "h": 27, "brg": 0, "wall": "#3d4145", "roof": "#2c2f33", "doors": 0},
            {"kind": "arch", "x": 524, "y": -1210, "len": 88, "wid": 58, "h": 24, "brg": 107, "wall": "#a9aca8", "roof": "#c9cbc6", "doors": 107},
            {"kind": "block", "x": 508, "y": -1266, "len": 96, "wid": 32, "h": 8, "brg": 107, "wall": "#b9b6aa", "roof": "#54585c"},
            {"kind": "arch", "x": 592, "y": -1076, "len": 66, "wid": 62, "h": 21, "brg": 113, "wall": "#9ea39f", "roof": "#b7bbb6", "doors": 293},
            {"kind": "hangar", "x": 668, "y": -910, "len": 62, "wid": 56, "h": 15, "brg": 23, "wall": "#c3bfb0", "roof": "#cfcbbd", "doors": 113},
            # The old civil terminal, red roofs, beside the asphalt ramp.
            {"kind": "terminal", "x": 798, "y": -1262, "len": 128, "wid": 20, "h": 8, "brg": 23, "wall": "#d9d5c8", "roof": "#a23a30"},
            {"kind": "terminal", "x": 756, "y": -1262, "len": 78, "wid": 11, "h": 6, "brg": 23, "wall": "#d9d5c8", "roof": "#a23a30"},
            {"kind": "terminal", "x": 822, "y": -1286, "len": 46, "wid": 18, "h": 7, "brg": 113, "wall": "#d9d5c8", "roof": "#a23a30"},
            {"kind": "block", "x": 772, "y": -1384, "len": 50, "wid": 14, "h": 7, "brg": 13, "wall": "#d9d5c8", "roof": "#a23a30"},
            {"kind": "tower", "x": 497, "y": -478, "len": 28, "wid": 20, "h": 26, "brg": 90, "wall": "#d2cfc4", "roof": "#5a5f63"},
            {"kind": "watertower", "x": 1203, "y": -728, "len": 18, "wid": 18, "h": 38, "brg": 0, "wall": "#e8e6e0", "roof": "#b5382c"},
            {"kind": "radome", "x": 1060, "y": -1246, "len": 14, "wid": 14, "h": 17, "brg": 0, "wall": "#e9ebea", "roof": "#e9ebea"},
            {"kind": "radome", "x": 1048, "y": -1272, "len": 19, "wid": 19, "h": 19, "brg": 0, "wall": "#e9ebea", "roof": "#e9ebea"},
            {"kind": "tank", "x": 1128, "y": -688, "len": 20, "wid": 20, "h": 11, "brg": 0, "wall": "#e9e7e0", "roof": "#dfddd6"},
            {"kind": "tank", "x": 1120, "y": -898, "len": 18, "wid": 18, "h": 10, "brg": 0, "wall": "#e9e7e0", "roof": "#dfddd6"},
            # The new civil terminal north of the field was a shell in March 1986 (it opened in April 1987).
            {"kind": "shell", "x": -892, "y": 1290, "len": 92, "wid": 78, "h": 15, "brg": 90, "wall": "#b8b6ae", "roof": "#9a9890"},
        ],
        "stands": [
            # x, y, compass heading, size
            (380, -1128, 90, "fighter"), (380, -1170, 90, "fighter"), (380, -1212, 90, "fighter"), (380, -1254, 90, "fighter"), (380, -1296, 90, "fighter"),
            (-2122, -340, 0, "alert"), (-2092, -345, 0, "alert"), (-2062, -352, 0, "alert"), (-2332, -320, 90, "alert"),
            (978, -350, 180, "heavy"), (900, -350, 180, "heavy"), (962, -560, 330, "heavy"), (1225, -480, 270, "heavy"), (1225, -580, 270, "heavy"),
            (470, -1070, 200, "helicopter"), (455, -1020, 200, "helicopter"),
        ],
        "clear": [[(-3400, 90), (620, 90), (620, 420), (100, 900), (100, 2100), (-3400, 2100)], [(-3050, -290), (-2430, -290), (-2430, -735), (-2700, -735), (-2780, -870), (-3050, -870)], [(-2300, -290), (-2000, -290), (-2000, -420), (-2300, -420)], [(1000, -780), (1180, -930), (1160, -1100), (1010, -1060)], [(1290, -900), (1500, -900), (1500, -1040), (1330, -1040)]],
        # Today's service roads and car parks of the new airport.
        "clearRoads": [[(-3400, 60), (600, 60), (600, 420), (100, 900), (100, 1500), (-3400, 1500)], [(-3050, -290), (-2430, -290), (-2430, -735), (-3050, -870)]],
        "keep": [],
    },
    "BIRK": {
        "photo": "natt.is aerial photos of July to September 1986",
        "taxiways": [
            ("W", 23, "asphalt", [(31990, 16452), (32100, 16464), (32437, 16506), (32500, 16515)]),
            ("E", 50, "asphalt", [(32530, 16392), (32640, 16392)]),
            ("E2", 23, "asphalt", [(32787, 16200), (32768, 16120), (32745, 16092)]),
            ("S", 18, "asphalt", [(32405, 15760), (32500, 15706), (32590, 15706), (32760, 15706)]),
            ("G", 12, "asphalt", [(32275, 16725), (32345, 16680), (32380, 16620), (32388, 16505)]),
        ],
        "strips": [(45, [(32100, 16025), (32750, 16669)]), (58, [(32468, 16995), (32450, 17185)])],
        "aprons": [
            ("asphalt", [(32075, 16538), (32375, 16562), (32381, 16495), (32075, 16459)]),
            ("asphalt", [(32612, 16419), (32610, 16244), (32787, 16187), (32787, 16262), (32665, 16262), (32665, 16337), (32727, 16344), (32710, 16531), (32856, 16550), (32850, 16619), (32787, 16665), (32625, 16475)]),
            ("asphalt", [(32372, 15795), (32395, 15805), (32415, 15760), (32390, 15745)]),
            ("asphalt", [(32745, 15715), (32830, 15725), (32835, 15645), (32785, 15645), (32785, 15690), (32748, 15690)]),
            ("asphalt", [(32104, 16775), (32267, 16975), (32290, 16980), (32325, 16930), (32330, 16800), (32225, 16610), (32155, 16620), (32180, 16660), (32125, 16710)]),
        ],
        "buildings": [],
        "pick": [((32327, 16580), "hangar"), ((32715, 16300), "hangar"), ((32440, 15815), "hangar"), ((32118, 16598), "hangar"), ((32095, 16540), "terminal"), ((32762, 15665), "hangar")],
        "stands": [(32100, 16505, 180, "fighter"), (32150, 16510, 180, "heavy"), (32220, 16518, 180, "heavy"), (32290, 16526, 180, "fighter"), (32335, 16530, 180, "helicopter"), (32640, 16300, 270, "heavy"), (32650, 16450, 270, "heavy"), (32680, 16500, 270, "fighter"), (32780, 16600, 230, "fighter")],
        "clear": [],
        # The rows of small hangars of the flying clubs stood here in 1986 as they do today.
        "keep": [[(32090, 16640), (32090, 16800), (32270, 17000), (32345, 16960), (32345, 16780), (32235, 16640)]],
    },
}
# Akureyri's ramp in August 1986, without today's northern extension.
HAND["BIAR"] = {
    "photo": "natt.is aerial photo of 3 August 1986",
    "taxiways": [("A", 40, "asphalt", [(208410, 193610), (208500, 193622)]), ("B", 18, "asphalt", [(208362, 193362), (208420, 193375), (208530, 193388)])],
    "strips": [],
    "aprons": [("asphalt", [(208262, 193643), (208452, 193658), (208470, 193575), (208428, 193503), (208375, 193482), (208370, 193400), (208385, 193380), (208400, 193285), (208312, 193265), (208318, 193330), (208296, 193480), (208290, 193558), (208245, 193556), (208238, 193600)])],
    "buildings": [],
    "pick": [((208306, 193580), "terminal"), ((208325, 193455), "hangar"), ((208333, 193360), "hangar"), ((208323, 193420), "hangar")],
    "stands": [(208360, 193630, 90, "heavy"), (208360, 193580, 90, "fighter"), (208360, 193530, 90, "fighter"), (208400, 193640, 180, "helicopter")],
    "clear": [[(208190, 193335), (208280, 193335), (208280, 193500), (208190, 193500)]],
    "keep": [],
}


# Paving the map leaves out: at Egilsstadir the loop taxiway really joins the end of the runway.
MORE_PAVING = {"BIEG": [[(381574, 168550), (381619, 168535), (381645, 168535), (381640, 168490), (381605, 168425), (381590, 168405), (381545, 168448)]]}


def js_blob(name):
    s = open(os.path.join(WORLD_DIR, name), encoding="utf-8").read()
    return base64.b64decode(re.search(r'__sf2w\("[^"]+","([^"]*)"', s)[1])


def world_buildings():
    """Every building of the world pack: x, y, length, width, height, angle."""
    idx = json.loads(js_blob("index.js"))
    raw = js_blob("buildings.js")
    out = []
    at = 4
    for _ in range(struct.unpack_from("<I", raw, 0)[0]):
        tx, ty, size = struct.unpack_from("<BBI", raw, at)
        b = zlib.decompress(raw[at + 6:at + 6 + size])
        at += 6 + size
        n = struct.unpack_from("<I", b, 0)[0]
        u = [np.frombuffer(b, "<u2", n, 4 + 2 * n * k).astype(float) for k in range(5)]
        v = [np.frombuffer(b, "u1", n, 4 + 10 * n + n * k).astype(float) for k in range(2)]
        out.append(np.stack([idx["x0"] + tx * idx["tileM"] + u[0] * 0.2, idx["y1"] - ty * idx["tileM"] - u[1] * 0.2, u[4] * 0.25, u[3] * 0.25, v[0] * 0.5, v[1] / 256 * math.pi], 1))
    return np.concatenate(out)


def rect(x, y, length, width, angle):
    c, s = math.cos(angle), math.sin(angle)
    return Polygon([(x + c * u * length / 2 - s * v * width / 2, y + s * u * length / 2 + c * v * width / 2) for u, v in ((-1, -1), (1, -1), (1, 1), (-1, 1))])


def runway_poly(r, extra=0.0, over=60.0):
    a, b = [(e["xM"], e["yM"]) for e in r["ends"]]
    d = math.hypot(b[0] - a[0], b[1] - a[1])
    ux, uy = (b[0] - a[0]) / d, (b[1] - a[1]) / d
    return LineString([(a[0] - ux * over, a[1] - uy * over), (b[0] + ux * over, b[1] + uy * over)]).buffer(r["widthM"] / 2 + extra, cap_style="flat")


def smooth(pts, passes=2, corner=30.0):
    """Rounds the bends: each corner is cut back by at most `corner` metres, twice."""
    for _ in range(passes):
        out = [pts[0]]
        for a, b in zip(pts, pts[1:]):
            d = math.hypot(b[0] - a[0], b[1] - a[1])
            if d < 1e-6:
                continue
            t = min(0.25, corner / d)
            out += [(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t), (b[0] - (b[0] - a[0]) * t, b[1] - (b[1] - a[1]) * t)]
        pts = out + [pts[-1]]
        corner /= 2
    return list(LineString(pts).simplify(0.15).coords)


def polys(g):
    if g.is_empty:
        return []
    return [p for p in (g.geoms if hasattr(g, "geoms") else [g]) if isinstance(p, Polygon) and p.area > 12]


def ring(c):
    out = []
    for x, y in list(c)[:-1]:
        out += [round(x, 1), round(y, 1)]
    return out


def bearing(dx, dy):
    return round(math.degrees(math.atan2(dx, dy)) % 360, 1)


def geometry(e):
    def line(q):
        g = [p for p in (q.get("geometry") or []) if p]
        return list(zip(*LL.transform([p["lon"] for p in g], [p["lat"] for p in g]))) if g else []
    if e["type"] == "way":
        return [line(e)]
    return [line(m) for m in e.get("members", []) if m.get("role") != "inner"]


def osm_recipe(af, aero):
    """The recipe of a small airfield from the map: what lies within reach of its runways."""
    reach = unary_union([runway_poly(r, 0, 100) for r in af["runways"]]).buffer(700)
    paved = any(r["surface"] == "asphalt" for r in af["runways"])
    rec = {"photo": None, "taxiways": [], "strips": [], "aprons": [], "buildings": [], "pick": [], "stands": [], "clear": [], "keep": []}
    for e in aero:
        t = e.get("tags", {})
        kind = t.get("aeroway")
        if kind not in ("taxiway", "taxilane", "apron", "hangar", "terminal"):
            continue
        for g in geometry(e):
            if len(g) < 2 or not reach.contains(Point(np.mean([p[0] for p in g]), np.mean([p[1] for p in g]))):
                continue
            s = t.get("surface", "")
            surface = "concrete" if "concrete" in s else "asphalt" if s in ("asphalt", "paved") else "gravel" if s in ("gravel", "grass", "unpaved", "ground", "dirt", "compacted", "fine_gravel") else "asphalt" if paved else "gravel"
            if kind in ("taxiway", "taxilane"):
                closed = g[0] == g[-1]
                if closed and Polygon(g).area < 2500 and len(g) < 7:
                    continue  # the outline of a painted stand, not a taxiway
                try:
                    w = float(re.match(r"[\d.]+", t.get("width", ""))[0])
                except TypeError:
                    w = 18.0 if paved else 12.0
                rec["taxiways"].append((t.get("ref", ""), min(max(w, 8), 45), surface, g))
            elif len(g) >= 4 and kind == "apron":
                rec["aprons"].append((surface, g))
            elif len(g) >= 4:
                rec["pick"].append((Polygon(g).representative_point().coords[0], kind, Polygon(g)))
    return rec


WALLS = ["#c9c6ba", "#b9bcbc", "#8fa0aa", "#a9aca4", "#d2cdbd"]
ROOFS = ["#8d9396", "#7d3b33", "#5c6a72", "#a7aaa8", "#4f6250"]


def build(af, rec, blds):
    runways = unary_union([runway_poly(r) for r in af["runways"]])
    inner = unary_union([runway_poly(r, -1.0, 59.0) for r in af["runways"]])
    big = max(r["lengthM"] for r in af["runways"]) >= 1800
    by = {"asphalt": [], "concrete": [], "gravel": [], "old": []}
    lines = []
    for name, width, surface, pts in rec["taxiways"]:
        c = smooth(list(pts))
        by[surface].append(LineString(c).buffer(width / 2, cap_style="round" if width < 20 else "flat"))
        lines.append((name, width, surface, c))
    for width, pts in rec["strips"]:
        by["old"].append(LineString(pts).buffer(width / 2, cap_style="flat"))
    for surface, pts in rec["aprons"]:
        by[surface].append(Polygon(pts).buffer(0))
    for pts in MORE_PAVING.get(af["id"], []):
        by["asphalt"].append(Polygon(pts))
    for x, y, hx, hy in rec.get("hardstands", []):
        by["old"] += [box(x - hx, y - hy, x + hx, y + hy), LineString([(x, y), (x, 395)]).buffer(8)]
    for x, y, a, b, deg in rec.get("runups", []):
        by["old"].append(rect(x, y, a, b, math.radians(deg)))
    for pad, frm in rec.get("pads", []):
        ang = math.atan2(pad[1] - frm[1], pad[0] - frm[0])
        by["concrete"].append(rect(*pad, 24, 24, ang))
        by["asphalt"] += [Point(pad).buffer(25), LineString([pad, frm]).buffer(11)]
        lines.append(("", 22, "asphalt", [frm, pad]))
    shelters = []
    for x, y, brg in rec.get("shelters", []):
        a = math.radians(brg)
        dx, dy = math.sin(a), math.cos(a)
        # The concrete in front of the doors widens towards the taxiway.
        near, far, side = 17, 46, (dy, -dx)
        by["concrete"].append(Polygon([(x + dx * d + side[0] * w, y + dy * d + side[1] * w) for d, w in ((near, -10), (far, -19), (far, 19), (near, 10))]))
        by["concrete"].append(rect(x, y, 37, 22, math.pi / 2 - a))
        shelters.append({"kind": "shelter", "x": x, "y": y, "len": 38, "wid": 24, "h": 9, "brg": brg, "wall": "#a7a69c", "roof": "#a7a69c", "doors": brg})

    concrete = unary_union(by["concrete"])
    asphalt = unary_union(by["asphalt"])
    # Joining everything and going out and back in again rounds the inner corners where taxiways meet runways and ramps.
    r = 14.0 if big else 7.0
    hard = unary_union([asphalt, concrete, runways]).buffer(r).buffer(-r)
    asphalt = hard.difference(concrete).difference(inner)
    asphalt = asphalt.buffer(-3).buffer(3.02).intersection(asphalt)  # no spikes
    gravel = unary_union(by["gravel"])
    if not gravel.is_empty:
        gravel = unary_union([gravel, runways]).buffer(6).buffer(-6).difference(inner).difference(unary_union([asphalt, concrete]))
    # The filleting can leave slivers along the runway: only what touches a real taxiway or ramp stays.
    touch = unary_union(by["asphalt"] + by["concrete"] + by["old"]).buffer(r + 1)
    concrete = concrete.difference(inner)
    old = unary_union(by["old"]).difference(unary_union([asphalt, concrete, inner])) if by["old"] else Polygon()
    pavements = []
    for kind, g in (("asphalt", asphalt), ("concrete", concrete), ("gravel", gravel), ("old", old)):
        if g.is_empty:
            continue
        for p in polys(g.simplify(0.3)):
            if kind == "asphalt" and not p.intersects(touch):
                continue
            if kind == "asphalt" and (touch.is_empty or p.intersection(touch).area < 0.5 * p.area):
                p = max(polys(p.intersection(touch)), key=lambda q: q.area, default=None)
                if p is None:
                    continue
            q = {"kind": kind, "ring": ring(p.exterior.coords)}
            holes = [ring(h.coords) for h in p.interiors if Polygon(h).area > 6]
            if holes:
                q["holes"] = holes
            if kind == "concrete":
                m = np.array(p.minimum_rotated_rectangle.exterior.coords)
                e = max(((m[i + 1] - m[i]) for i in range(2)), key=lambda v: np.hypot(*v))
                q["axisDeg"] = bearing(*e)
            pavements.append(q)
    paved = unary_union([asphalt, concrete, gravel])

    # Painted lines: yellow centre lines, and holding positions a set way short of each hard runway.
    centre, holds = [], []
    painted = unary_union([asphalt, concrete])
    for name, width, surface, c in lines:
        if surface == "gravel" or painted.is_empty:
            continue
        seg = LineString(c).intersection(painted)
        for s in (seg.geoms if hasattr(seg, "geoms") else [seg]):
            if isinstance(s, LineString) and s.length > 8:
                centre.append({"widthM": width, "xy": [round(v, 1) for p in s.coords for v in p]})
        for rw in af["runways"]:
            if rw["surface"] != "asphalt":
                continue
            back = 75 if rw["lengthM"] >= 1800 else 45
            edge = runway_poly(rw, back - rw["widthM"] / 2, 0).exterior
            hit = LineString(c).intersection(edge)
            for p in (hit.geoms if hasattr(hit, "geoms") else [hit]):
                if not isinstance(p, Point) or not painted.contains(p) or any(math.hypot(p.x - h[0], p.y - h[1]) < 30 for h in holds):
                    continue
                L = LineString(c)
                at = L.project(p)
                q0, q1 = L.interpolate(max(at - 2, 0)), L.interpolate(min(at + 2, L.length))
                ax = LineString([(e["xM"], e["yM"]) for e in rw["ends"]])
                d = 1 if q1.distance(ax) < q0.distance(ax) else -1
                holds.append((round(p.x, 1), round(p.y, 1), bearing((q1.x - q0.x) * d, (q1.y - q0.y) * d), min(width, 30)))

    # Buildings: the ones drawn by hand, and map buildings turned into hangars and terminals. What they replace, or what stands on paving, is hidden.
    out = [dict(b) for b in rec["buildings"]] + shelters
    reach = unary_union([runways, paved]).buffer(900)
    x0, y0, x1, y1 = reach.bounds
    near = blds[(blds[:, 0] > x0) & (blds[:, 0] < x1) & (blds[:, 1] > y0) & (blds[:, 1] < y1)]
    shapes = [rect(*b[:4], b[5]) for b in near]
    hide = set()
    for k, item in enumerate(rec.get("pick", [])):
        at, kind = Point(item[0]), item[1]
        outline = item[2] if len(item) > 2 else None
        cand = [i for i, s in enumerate(shapes) if s.buffer(1).contains(at) or (outline is not None and s.intersection(outline).area > 0.4 * s.area)]
        if cand:
            i = max(cand, key=lambda j: shapes[j].area)
            x, y, length, width, height, ang = near[i]
        elif outline is not None:
            continue  # not in the game's buildings: too small, or newer
        else:
            raise SystemExit(f"{af['id']}: no building at {item[0]}")
        hide.update(cand)
        if length * width < 90:
            kind = "block"
        b = {"kind": kind, "x": x, "y": y, "len": length, "wid": width, "h": max(height, 4.0), "brg": bearing(math.cos(ang), math.sin(ang)), "wall": WALLS[(k * 7 + len(af["id"])) % 5], "roof": ROOFS[(k * 3 + int(x)) % 5]}
        if kind == "hangar":
            b["h"] = max(b["h"], min(6 + 0.12 * width, 14))
            # The doors are on the side with the nearest paving in front of it.
            best = None
            for q in range(4):
                a = ang + q * math.pi / 2
                half = (length if q % 2 == 0 else width) / 2
                px, py = x + math.cos(a) * (half + 12), y + math.sin(a) * (half + 12)
                d = Point(px, py).distance(paved if not paved.is_empty else runways)
                span = width if q % 2 == 0 else length
                score = d - 0.1 * span
                if best is None or score < best[0]:
                    best = (score, bearing(math.cos(a), math.sin(a)))
            b["doors"] = best[1]
        out.append(b)
    new = unary_union([rect(b["x"], b["y"], b["len"], b["wid"], math.radians(90 - b["brg"])) for b in out]) if out else Polygon()
    clear = [Polygon(p) for p in rec["clear"]]
    keep = [Polygon(p) for p in rec["keep"]]
    for i, s in enumerate(shapes):
        c = s.centroid
        if any(p.contains(c) for p in keep):
            continue
        if any(p.contains(c) for p in clear) or s.intersection(new).area > 0.25 * s.area or s.intersection(paved).area > (0.35 if s.area > 200 else 0.05) * s.area or s.intersection(runways.buffer(12)).area > 0:
            hide.add(i)

    # Where aircraft can park: by hand for the big fields, else a row on each ramp, clear of its edges, of buildings and of the runway.
    stands = [{"x": x, "y": y, "hdg": h, "size": s} for x, y, h, s in rec["stands"]]
    if not stands:
        solid = unary_union([shapes[i] for i in range(len(shapes)) if i not in hide] + [new]).buffer(14)
        for surface, pts in rec["aprons"]:
            p = Polygon(pts).buffer(0)
            free = p.buffer(-9).difference(solid).difference(runways.buffer(70))
            if free.is_empty:
                continue
            m = np.array(p.minimum_rotated_rectangle.exterior.coords)
            e0, e1 = m[1] - m[0], m[2] - m[1]
            if np.hypot(*e0) < np.hypot(*e1):
                e0, e1 = e1, e0
            u, v = e0 / np.hypot(*e0), e1 / np.hypot(*e1)
            c = np.array(p.centroid.coords[0])
            nr = np.array(runways.boundary.interpolate(runways.boundary.project(Point(c))).coords[0]) - c
            face = bearing(*(v if np.dot(v, nr) > 0 else -v))
            half = np.hypot(*e0) / 2
            for k in range(int(-half // 32), int(half // 32) + 1):
                q = c + u * k * 32
                if free.contains(Point(q)) and len(stands) < 8:
                    room = Point(q).distance(p.boundary)
                    stands.append({"x": round(q[0], 1), "y": round(q[1], 1), "hdg": face, "size": "heavy" if room > 24 else "fighter"})

    for b in out:
        for k in ("x", "y", "len", "wid", "h"):
            b[k] = round(float(b[k]), 1)
    if not pavements and not out:
        return None
    lay = {"schemaVersion": 1, "id": af["id"], "source": ("OpenStreetMap; " + rec["photo"]) if rec["photo"] else "OpenStreetMap", "pavements": pavements, "centreLines": centre,
           "holds": [{"x": h[0], "y": h[1], "hdg": h[2], "widthM": h[3]} for h in holds], "buildings": out, "stands": stands,
           "hideBuildings": [round(float(v), 1) for i in sorted(hide) for v in near[i][:2]]}
    ground = unary_union([paved] + [rect(b["x"], b["y"], b["len"], b["wid"], math.radians(90 - b["brg"])) for b in out])
    lay["levels"] = level_posts(ground)
    if rec["strips"]:
        lay["closedStrips"] = [{"widthM": w, "xy": [v for p in pts for v in p]} for w, pts in rec["strips"]]
    if rec.get("clearRoads"):
        lay["clearRoads"] = [[v for p in q for v in p] for q in rec["clearRoads"]]
    return lay


POST_M = 64.0
CELLS = 200  # posts from one tile to the next
_TILES = {}


def post_height(i, j):
    """Height of the 64 m post i east and j south of the grid's north-west corner; None at sea or off the map."""
    k = (i // CELLS, j // CELLS)
    if k not in _TILES:
        f = os.path.join("h", f"h_{k[0]}_{k[1]}.js")
        t = None
        if os.path.exists(os.path.join(WORLD_DIR, f)):
            d = np.frombuffer(zlib.decompress(js_blob(f)), "<u2").reshape(CELLS + 1, CELLS + 1).astype("uint64")
            idx = json.loads(js_blob("index.js"))
            t = (np.cumsum(d, axis=1, dtype="uint64") & 0xFFFF) * idx["hStep"] - idx["hOffset"]
        _TILES[k] = t
    t = _TILES[k]
    return None if t is None else float(t[j % CELLS, i % CELLS])


def level_posts(ground):
    """The survey behind the height map took large hangars for hills. Under and beside paving and buildings (`ground`), a post is put at the height of
    the land around it: humps narrower than 256 m go (a morphological opening), then a light smoothing. Returns i, j, height, ... of the posts that change."""
    x0, y0, x1, y1 = ground.bounds
    pad = 6
    i0, i1 = int((x0 - X0) // POST_M) - pad, int((x1 - X0) // POST_M) + 1 + pad
    j0, j1 = int((Y1 - y1) // POST_M) - pad, int((Y1 - y0) // POST_M) + 1 + pad
    raw = [[post_height(i, j) for i in range(i0, i1 + 1)] for j in range(j0, j1 + 1)]
    h = np.array([[np.nan if v is None or v < 0.5 else v for v in r] for r in raw])
    if np.isnan(h).all():
        return []

    def window(a, r, f):
        p = np.pad(a, r, constant_values=np.nan)
        w = np.lib.stride_tricks.sliding_window_view(p, (2 * r + 1, 2 * r + 1)).reshape(*a.shape, -1)
        with np.errstate(all="ignore"):
            return f(w, axis=-1)

    import warnings
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        opened = window(window(h, 2, np.nanmin), 2, np.nanmax)
        # An opening also shaves the tops of real rises: keep whatever is less than a building's worth.
        flat = np.where(h - opened > 1.0, opened, h)
        for _ in range(2):
            flat = window(flat, 1, np.nanmean)
    out = []
    for j in range(pad - 2, h.shape[0] - pad + 2):
        for i in range(pad - 2, h.shape[1] - pad + 2):
            if np.isnan(h[j, i]):
                continue
            d = Point(X0 + (i0 + i) * POST_M, Y1 - (j0 + j) * POST_M).distance(ground)
            w = 1.0 if d <= 64 else max(0.0, 1 - (d - 64) / 64)
            v = h[j, i] + (flat[j, i] - h[j, i]) * w
            if abs(v - h[j, i]) >= 0.05:
                out += [i0 + i, j0 + j, round(float(v), 2)]
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--osm", required=True)
    ap.add_argument("--out", default=os.path.join(ROOT, "content", "airfield-layouts"))
    ap.add_argument("--only")
    ap.add_argument("--airfields", default=os.path.join(ROOT, "content", "airfields"), help="folder of airfield files (packs/<map>/airfields for another map)")
    a = ap.parse_args()
    aero = json.load(open(a.osm if a.osm.endswith(".json") else os.path.join(a.osm, "aeroway-iceland.json"), encoding="utf-8"))["elements"]
    blds = world_buildings()
    os.makedirs(a.out, exist_ok=True)
    total = 0
    for f in sorted(glob.glob(os.path.join(a.airfields, "*.json"))):
        af = json.load(open(f, encoding="utf-8"))
        if a.only and af["id"] != a.only:
            continue
        lay = build(af, HAND.get(af["id"]) or osm_recipe(af, aero), blds)
        if not lay:
            continue
        text = json.dumps(lay, separators=(",", ":"), ensure_ascii=False)
        with open(os.path.join(a.out, os.path.basename(f)), "w", encoding="utf-8") as o:
            o.write(text + "\n")
        total += len(text)
        print(f"{af['id']}: {len(lay['pavements'])} paved areas, {len(lay['centreLines'])} lines, {len(lay['holds'])} holds, {len(lay['buildings'])} buildings, {len(lay['stands'])} stands, {len(lay['hideBuildings']) // 2} hidden")
    print(f"{total // 1024} kB in all")


if __name__ == "__main__":
    main()
