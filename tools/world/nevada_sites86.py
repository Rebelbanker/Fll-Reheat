#!/usr/bin/env python3
"""The 1986 colours of Nevada for build_imagery_s2.py --then, in one file: Las Vegas (from nevada_built86.py) and the range sites that changed since,
all brought to Sentinel-2's reflectance. Bands: built on in 1986, changed since (1 = use 1986), red, green, blue.

Usage: nevada_sites86.py <built86.tif> <landsat_fit.json> <sentinel_dir> <landsat p40r34 prefix> <out_dir>
"""
import json, sys
import numpy as np, rasterio
from rasterio.warp import Resampling, reproject, transform
from rasterio.windows import Window
built, fit, s2, l5, out = sys.argv[1:6]
FIT = json.load(open(fit)); GAIN = json.load(open(f'{s2}/gain.json'))
with rasterio.open(built) as d:
    a, p = d.read(), d.profile
ok = a[2] > 0
r = [np.where(ok, np.polyval(FIT[k], a[4 - k]), 0) for k in range(3)]
with rasterio.open(f'{out}/then_vegas.tif', 'w', **p) as o: o.write(np.stack([a[0], a[1], *r]).astype('float32'))
SITES = [('tolicha1', 37.3628, -116.8278, 2700, '11SNB'), ('tolicha2', 37.4265, -116.8530, 2800, '11SNB'), ('groom', 37.2380, -115.7960, 3300, '11SPB')]
for name, la, lo, rad, s in SITES:
    d = [rasterio.open(f'{l5}{b}.TIF') for b in (3, 2, 1)]
    (x,), (y,) = transform('EPSG:4326', d[0].crs, [lo], [la]); R, C = d[0].index(x, y); H = 300
    w = Window(C - H, R - H, 2 * H, 2 * H); tf = d[0].window_transform(w); yy, xx = np.mgrid[:2 * H, :2 * H]; q = np.hypot(yy - H, xx - H) * 30
    bands = []
    for k, b in enumerate(('B04', 'B03', 'B02')):
        v = d[k].read(1, window=w, boundless=True).astype('float32'); z = np.zeros(v.shape, 'float32')
        with rasterio.open(f'{s2}/{s}_{b}.tif') as t: reproject(rasterio.band(t, 1), z, dst_transform=tf, dst_crs=d[k].crs, resampling=Resampling.average)
        z *= GAIN[s][k] / 1e4
        m = (q > rad) & (q < 8500) & (z > .03) & (v > 0) & (v < 250); pf = np.polyfit(v[m], z[m], 1); e = abs(np.polyval(pf, v) - z); m &= e < np.quantile(e[m], .8); pf = np.polyfit(v[m], z[m], 1)
        print(name, b, pf.round(5), 'typical error', round(float(e[m].mean()), 4)); bands.append(np.polyval(pf, v))
    p.update(height=2 * H, width=2 * H, transform=tf, crs=d[0].crs)
    with rasterio.open(f'{out}/then_{name}.tif', 'w', **p) as o: o.write(np.stack([np.zeros_like(z), (q < rad - 200).astype('float32'), *bands]).astype('float32'))
