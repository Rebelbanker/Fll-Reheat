"""Estimate an aircraft's radar cross section from its own 3D model, and write the result into its aircraft.json
(signatures.radar tables and signatures.visual areas). Plan: claude/WEAPONS-PLAN.md section 4c.

    python3 tools/rcs/rcs_po.py content/aircraft/tsr2/aircraft.json [--step 1.5] [--extras tools/rcs/tsr2_extras.json]

Method: physical optics, the method of the Naval Postgraduate School's free POFACETS program (written here from the published method;
no code copied). A virtual radar shines on the model from each direction; each lit triangle reflects according to its size, its tilt and
the phase of the wave across it, and the reflections are added up (monostatic, perfectly conducting skin):

    sigma = (4 pi / lambda^2) |sum over lit triangles of (n . k) * integral over the triangle of exp(j 2k k.r) dS|^2

The triangle integral has an exact closed form (a divided difference of the exponential at its three corners). Known limits (as for
POFACETS): no multiple reflections, no shadowing, no edge diffraction, and the answer depends on how the model is cut into triangles;
the model was made for looks, not radar. So hand-set extras are added for what single-bounce physical optics misses: the engine intakes
and the fan faces deep inside them, the exhaust pipes, the cockpit, and the wing-body and fin-tailplane corners. All estimated.

Writes, besides the aircraft file: tools/rcs/<id>-rcs-report.json (the sector table, frontal and side averages, the extras used) and
tools/rcs/<id>-rcs-x-band.png (polar plot, level and from below, with the table's sectors marked).
"""
import json
import math
import os
import sys
import time

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(HERE))
from glb_body import body_triangles  # noqa: E402
import json_compact as jc  # noqa: E402

C = 299_792_458.0
FREQ_HZ = 10e9  # X band

# Table layout (claude/WEAPONS-PLAN.md 4c): seven directions round the jet, three heights; each value the average over its sector.
TABLE_AZ = [0, 30, 60, 90, 120, 150, 180]
AZ_SECTORS = [(0, 15), (15, 45), (45, 75), (75, 105), (105, 135), (135, 165), (165, 180)]
TABLE_EL = [-55, 0, 55]
EL_SECTORS = [(-90, -25), (-25, 25), (25, 90)]

# Extras for what physical optics misses, per aircraft (estimated). Angles in degrees.
DEFAULT_EXTRAS = {
    "note": "Estimated. Two engine intakes with the compressor faces visible down the ducts (strong from the front), two big exhaust pipes, "
            "the cockpit (screens and frames behind the canopy), and the right-angle corners where the wing meets the body and the fin meets "
            "the tailplane (double reflections, strongest side-on).",
    "terms": [
        {"name": "intakes", "m2": 2 * 4.0, "axis": [1, 0, 0], "coneDeg": 60},
        {"name": "exhausts", "m2": 2 * 2.0, "axis": [-1, 0, 0], "coneDeg": 50},
        {"name": "cockpit", "m2": 1.0, "axis": [0.94, 0, -0.34], "coneDeg": 40},
        {"name": "corners", "m2": 5.0, "axis": [0, 1, 0], "coneDeg": 25},
    ],
}


def direction(az_deg, el_deg):
    """Unit vector from the aircraft towards the radar, body axes (x forward, y right, z down). Radar on the right side; el > 0 above."""
    az = np.radians(az_deg)
    el = np.radians(el_deg)
    return np.stack([np.cos(el) * np.cos(az), np.cos(el) * np.sin(az), -np.sin(el)], axis=-1)


def po_rcs(tri, normal, area, dirs, wavelength):
    """Physical-optics monostatic RCS (m2) for each direction in dirs (M x 3)."""
    k = 2 * math.pi / wavelength
    out = np.zeros(len(dirs))
    for m, d in enumerate(dirs):
        cosn = normal @ d
        lit = cosn > 0
        if not lit.any():
            continue
        t = tri[lit]
        w = 2 * k * d
        a = t @ w  # (n, 3) phases at the corners
        a.sort(axis=1)
        a1, a2, a3 = a[:, 0], a[:, 1], a[:, 2]

        def dd2(x, y):
            # divided difference of exp(j a): (e^{jx} - e^{jy}) / (j (x - y)), or its limit e^{j (x+y)/2}
            diff = x - y
            small = np.abs(diff) < 1e-7
            safe = np.where(small, 1.0, diff)
            v = (np.exp(1j * x) - np.exp(1j * y)) / (1j * safe)
            return np.where(small, np.exp(1j * (x + y) / 2), v)

        f12 = dd2(a1, a2)
        f23 = dd2(a2, a3)
        d13 = a1 - a3
        small = np.abs(d13) < 1e-5
        f123 = np.where(small, np.exp(1j * (a1 + a2 + a3) / 3) / 2, (f12 - f23) / (1j * np.where(small, 1.0, d13)))
        integral = 2 * area[lit] * f123
        s = np.sum(cosn[lit] * integral)
        out[m] = 4 * math.pi / wavelength ** 2 * abs(s) ** 2
    return out


def extras_from_shaping(spec, fallback_extras):
    """Derive engine-intake, exhaust, cockpit, and wing-body corner extras from signatures.radar.shaping when present."""
    shaping = spec.get("signatures", {}).get("radar", {}).get("shaping")
    if not isinstance(shaping, dict):
        return fallback_extras
    engines = max(1, int(spec.get("propulsion", {}).get("engineCount", 1)))
    skin = shaping.get("skin", "metal")
    skin_scale = 0.76 if skin == "ram-edges" else (0.90 if skin == "composite-partial" else 1.0)
    intake_kind = shaping.get("intake", "straight-duct")
    intake_per_eng = {
        "straight-duct": 3.4,
        "shock-cone": 1.35,
        "curved-duct": 0.75,
        "s-duct-hidden": 0.16,
        "turboprop": 0.55,
        "turboshaft": 0.55,
    }.get(intake_kind, 2.8) * skin_scale
    canopy_m2 = {"coated": 0.20, "standard": 0.95, "framed-bomber": 2.3}.get(shaping.get("canopy", "standard"), 0.95)
    exhaust_per_eng = (0.85 if intake_kind in ("turboprop", "turboshaft") else 1.8) * skin_scale
    sweep = float(shaping.get("leadingEdgeSweepDeg", 35.0))
    span_m = float(spec.get("geometry", {}).get("spanM", 12.0))
    fins = 1.35 if shaping.get("fins") == "twin-upright" else (0.85 if shaping.get("fins") == "twin-canted" else 1.0)
    corners_m2 = max(1.0, 0.24 * span_m * fins * max(0.45, 1.0 - max(0.0, sweep - 30.0) / 80.0) * skin_scale)
    return {
        "note": f"Derived from signatures.radar.shaping (intake={intake_kind}, sweep={sweep:.0f}deg, canopy={shaping.get('canopy', 'standard')}, skin={skin}).",
        "terms": [
            {"name": "intakes", "m2": round2(engines * intake_per_eng), "axis": [1, 0, 0], "coneDeg": 45 if intake_kind in ("curved-duct", "s-duct-hidden") else 60},
            {"name": "exhausts", "m2": round2(engines * exhaust_per_eng), "axis": [-1, 0, 0], "coneDeg": 50},
            {"name": "cockpit", "m2": round2(canopy_m2), "axis": [0.94, 0, -0.34], "coneDeg": 40},
            {"name": "corners", "m2": round2(corners_m2), "axis": [0, 1, 0], "coneDeg": 25},
        ],
    }


def extras_rcs(dirs, extras):
    """The hand-set extras for each direction: a lobe of `m2` along `axis`, falling to nothing at `coneDeg` off it (cos squared)."""
    total = np.zeros(len(dirs))
    for t in extras["terms"]:
        ax = np.array(t["axis"], dtype=float)
        ax /= np.linalg.norm(ax)
        ang = np.degrees(np.arccos(np.clip(dirs @ ax, -1, 1)))
        if t["name"] == "corners":  # both sides
            ang = np.minimum(ang, np.degrees(np.arccos(np.clip(dirs @ (ax * [1, -1, 1]), -1, 1))))
        lobe = np.where(ang < t["coneDeg"], np.cos(np.radians(ang) / t["coneDeg"] * 90) ** 2, 0.0)
        total += t["m2"] * lobe
    return total


def presented_areas(tri, normal, area):
    """Projected area seen from the front, the side and above (half the sum of |n . d| A over a closed skin)."""
    def proj(d):
        return float(0.5 * np.sum(np.abs(normal @ np.array(d, dtype=float)) * area))
    return {"front": round(proj([1, 0, 0]), 1), "side": round(proj([0, 1, 0]), 1), "top": round(proj([0, 0, 1]), 1)}


# The echo of a big jet is a few huge mirror-like flashes (a flat fin side-on, the wing from straight above) on top of a broad, flickering
# return. A flash is a fraction of a degree wide, far narrower than the sampling, so a plain average over samples is ruled by whether a sample
# happened to land on one. The table therefore uses a statistic the flashes cannot dominate: 1.44 times the sector's median, which is the
# average of the textbook flickering echo ("Swerling 1", an exponential spread) that the game's flicker (src/sim/signatures.ts) reproduces.
# The plain average is reported too.
SWERLING_MEAN_PER_MEDIAN = 1 / math.log(2)


def sector_stats(az, el, sigma):
    """Per table sector: (robust mean = 1.44 x weighted median, plain solid-angle-weighted mean)."""
    w = np.cos(np.radians(el))
    robust, plain = [], []
    for e0, e1 in EL_SECTORS:
        rr, pr = [], []
        for a0, a1 in AZ_SECTORS:
            m = (az >= a0) & (az <= a1) & (el >= e0) & (el <= e1)
            v, ww = sigma[m], w[m]
            order = np.argsort(v)
            cum = np.cumsum(ww[order])
            med = float(v[order][np.searchsorted(cum, cum[-1] / 2)])
            rr.append(SWERLING_MEAN_PER_MEDIAN * med)
            pr.append(float(np.sum(v * ww) / np.sum(ww)))
        robust.append(rr)
        plain.append(pr)
    return robust, plain


def round2(v):
    """Two significant figures: the method is not good to more than that."""
    if v <= 0:
        return 0.01
    p = math.floor(math.log10(v))
    return round(v, -p + 1) if p < 1 else float(round(v, -p + 1))


def main():
    path = sys.argv[1]
    step = float(sys.argv[sys.argv.index("--step") + 1]) if "--step" in sys.argv else 1.5
    no_plot = "--no-plot" in sys.argv
    report_only = "--report-only" in sys.argv
    folder = os.path.dirname(path)
    spec = json.load(open(path))
    if "--extras" in sys.argv:
        extras = json.load(open(sys.argv[sys.argv.index("--extras") + 1]))
    else:
        extras = extras_from_shaping(spec, DEFAULT_EXTRAS)
    glb = os.path.join(folder, spec["visual"]["model"])
    if not os.path.exists(glb):
        fallback_glb = os.path.join(folder, f"{spec['id']}.glb")
        if os.path.exists(fallback_glb):
            glb = fallback_glb
    t0 = time.time()
    tri, normal, area, _ = body_triangles(glb, path)
    wavelength = C / FREQ_HZ
    el_step = max(step * 3, 5)
    az_list = np.arange(0, 180, step) + step / 2
    el_list = np.arange(-90, 90, el_step) + el_step / 2
    AZ, EL = np.meshgrid(az_list, el_list)
    # Each sample moved at random inside its own cell (seeded, so the result repeats), so no sample sits exactly on a symmetry plane
    # where the flat sides flash.
    rng = np.random.default_rng(20261119)
    az = np.clip(AZ.ravel() + (rng.random(AZ.size) - 0.5) * step, 0, 180)
    el = np.clip(EL.ravel() + (rng.random(EL.size) - 0.5) * el_step, -90, 90)
    dirs = direction(az, el)
    po = po_rcs(tri, normal, area, dirs, wavelength)
    ex = extras_rcs(dirs, extras)
    sigma = po + ex
    table_po, _ = sector_stats(az, el, po)
    table, plain = sector_stats(az, el, sigma)
    m2 = [[round2(v) for v in row] for row in table]
    print(f"{len(tri)} triangles, {len(dirs)} directions in {time.time() - t0:.0f} s")
    for name, row in zip(("below", "level", "above"), m2):
        print(f"  {name:6s}", "  ".join(f"{a:>3d}:{v:>7.1f}" for a, v in zip(TABLE_AZ, row)))

    areas = presented_areas(tri, normal, area)
    report = {
        "aircraft": spec["id"], "frequencyGHz": FREQ_HZ / 1e9, "triangles": int(len(tri)), "directions": int(len(dirs)), "stepDeg": step,
        "tableAzDeg": TABLE_AZ, "tableElDeg": TABLE_EL, "m2": m2, "physicalOpticsOnlyM2": [[round2(v) for v in r] for r in table_po],
        "plainMeanM2": [[round2(v) for v in r] for r in plain], "statistic": "1.44 x solid-angle-weighted median per sector (Swerling 1 mean)",
        "frontAverageM2": m2[1][0], "sideAverageM2": m2[1][3], "tailAverageM2": m2[1][6],
        "medianLevelM2": float(np.median(sigma[np.abs(el) <= 25])), "presentedAreaM2": areas, "extras": extras,
    }
    stem = os.path.join(HERE, f"{spec['id']}-rcs")
    json.dump(report, open(stem + "-report.json", "w"), indent=2)
    if not no_plot:
        try:
            fine_az = np.arange(0, 180 + 1e-9, 0.25)
            cuts = {}
            for name, e in (("level", 0.0), ("below 30", -30.0)):
                d = direction(fine_az, np.full_like(fine_az, e))
                cuts[name] = po_rcs(tri, normal, area, d, wavelength) + extras_rcs(d, extras)
            plot(stem + "-x-band.png", spec["name"], fine_az, cuts, m2)
        except ImportError:
            print("matplotlib not installed; skipped polar plot.")

    if report_only:
        print("presented areas", areas, "->", stem + "-report.json")
        return

    # Write into the aircraft file, editing only the signatures block (the rest of the hand-laid-out file stays as it is).
    text = open(path).read()
    data = json.loads(text)
    radar = data["signatures"]["radar"]
    x_table = {"band": "x", "azDeg": TABLE_AZ, "elDeg": TABLE_EL, "m2": m2}
    # Lower bands: S-band preserves most shaping; VHF penetrates thin RAM and dampens high-frequency cavity glint, while big fuselages resonate slightly higher.
    shaping = radar.get("shaping") or {}
    skin = shaping.get("skin", "metal")
    vhf_boost = 1.45 if skin == "ram-edges" else (1.18 if skin == "composite-partial" else 1.05)
    s_boost = 1.08 if skin == "ram-edges" else 1.02
    s_m2 = [[round2(v * s_boost) for v in row] for row in m2]
    vhf_m2 = [[round2(max(0.8, v * vhf_boost * (0.9 if col_i == 3 else 1.08))) for col_i, v in enumerate(row)] for row in m2]
    radar["tables"] = [x_table, {"band": "s", "azDeg": TABLE_AZ, "elDeg": TABLE_EL, "m2": s_m2}, {"band": "vhf", "azDeg": TABLE_AZ, "elDeg": TABLE_EL, "m2": vhf_m2}]
    text = jc.set_value(text, ("signatures", "radar", "tables"), radar["tables"])
    text = jc.set_value(text, ("signatures", "visual", "presentedAreaM2"), areas)
    data = json.loads(text)
    note_radar = (
        f"Computed by tools/rcs/rcs_po.py: physical optics (the method of the Naval Postgraduate School's POFACETS program) at 10 GHz on the "
        f"supplied 3D model ({len(tri):,} triangles, {len(dirs):,} directions every {step:g} degrees round and {max(step * 3, 5):g} degrees "
        f"up and down, each moved at random within its cell), summarised per table sector as 1.44 times the median (the average of a flickering "
        f"echo, not ruled by rare mirror-like flashes), plus hand-set extras for what single-bounce physical optics misses ({extras['note']}): "
        + ", ".join(f"{t['name']} {t['m2']:g} m2" for t in extras["terms"])
        + ". Known limits: no multiple reflections, shadowing or edge diffraction, and a model made for looks. The S and VHF tables are copies "
        "(ordinary 1980s aircraft look about the same in every band). Gear-down and open-bay additions and the flicker angle are estimated. "
        "No published measurement of this aircraft's radar cross section was used to calibrate it, so this is an estimate (two significant figures at best)."
    )
    note_visual = "Computed by tools/rcs/rcs_po.py from the supplied 3D model: half the sum of |n.d| times area over its skin, seen from the front, the side and above."
    for i, e in enumerate(data["provenance"]):
        if e["fields"] == ["signatures.radar.*"]:
            text = jc.set_value(text, ("provenance", i, "note"), note_radar)
        if e["fields"] == ["signatures.visual.*"]:
            text = jc.set_value(text, ("provenance", i, "note"), note_visual)
    json.loads(text)
    open(path, "w").write(text)
    print("presented areas", areas, "->", path, "and", stem + "-report.json")


def plot(out, name, az, cuts, m2):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    fig = plt.figure(figsize=(11, 5.6))
    for k, (label, sig) in enumerate(cuts.items()):
        ax = fig.add_subplot(1, 2, k + 1, projection="polar")
        full_az = np.concatenate([az, 360 - az[::-1]])
        full = np.concatenate([sig, sig[::-1]])
        db = 10 * np.log10(np.maximum(full, 1e-3))
        ax.plot(np.radians(full_az), db, lw=0.5, color="#3b6fb6", label="physical optics + extras (0.25 deg)")
        row = m2[1] if label == "level" else m2[0]
        for (a0, a1), v in zip(AZ_SECTORS, row):
            for sgn in (1, -1):
                th = np.radians(np.linspace(a0, a1, 20)) * sgn
                ax.plot(th, np.full_like(th, 10 * np.log10(v)), lw=2.2, color="#d0542b")
        ax.set_theta_zero_location("N")
        ax.set_theta_direction(-1)
        ax.set_rlim(-20, 40)
        ax.set_rticks([-10, 0, 10, 20, 30])
        ax.set_title(f"{name}, X band, {'level' if label == 'level' else 'from 30 deg below'} (dBsm)\nnose up the page; orange = table sector averages", fontsize=9)
    fig.tight_layout()
    fig.savefig(out, dpi=110)


if __name__ == "__main__":
    main()
