#!/usr/bin/env python3
"""Ground pictures for a map made straight from Sentinel-2 scenes (10 m, free and open Copernicus data) instead of EOX's ready-made mosaic.

Writes the same files as build_imagery.py: <world>/i/i_<tx>_<ty>.js (1548 px, 8.3 m a pixel) and <world>/ov_cache/<tx>_<ty>.webp.
The ground shader brightens the photo with a fixed curve (groundDetail.ts, "calibration"), so the picture is stored through the reverse of that curve:
what the game then draws is the reflectance the satellite measured, and white dry lakes keep their detail instead of clipping.

Places that have changed since 1986 are taken back with a Landsat 5 picture of June 1986 (--then, made by nevada_built86.py): ground built on since then
is painted with the desert that was there, and Lake Mead is filled to its 1986 shore (--lake, a mask in the height model's grid).

Usage: build_imagery_s2.py <world_dir> <scene_dir> [--then built86.tif] [--lake mead86.tif] [--only tx,ty ...]
"""
import argparse, glob, json, multiprocessing as mp, os, sys, time
import cv2, numpy as np, rasterio
from rasterio.transform import from_origin
from rasterio.warp import Resampling, reproject, transform_bounds
from rasterio.windows import from_bounds
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import IMG_BORDER, IMG_PX, LOCAL, OV_PX, TILE_M, tile_north, tile_west, write_blob  # noqa: E402

N = IMG_PX + 2 * IMG_BORDER
PX = TILE_M / IMG_PX
NOV = OV_PX + 2 * (IMG_BORDER // (IMG_PX // OV_PX))
WATER = np.array([0.022, 0.040, 0.050], 'float32')
ap = argparse.ArgumentParser()
ap.add_argument('world'); ap.add_argument('scenes'); ap.add_argument('--then', nargs='*', default=[]); ap.add_argument('--marks', help='JSON list of {at: [lat, lon], width, colour: [r, g, b] reflectance, line: [[east, north], ...]}: dirt roads and strips drawn over the picture'); ap.add_argument('--lake'); ap.add_argument('--only', nargs='*'); ap.add_argument('--quality', type=int, default=84)
ap.add_argument('--keep', default='', help='JSON list of [lon, lat, metres]: always today\'s picture here (bases that existed)')
a = ap.parse_args()
GAIN = json.load(open(f'{a.scenes}/gain.json')) if os.path.exists(f'{a.scenes}/gain.json') else {}
GRAIN = np.load(f'{a.scenes}/grain.npy') if os.path.exists(f'{a.scenes}/grain.npy') else None
MARKS = json.load(open(a.marks)) if a.marks else []
NAMES = sorted({os.path.basename(p)[:5] for p in glob.glob(f'{a.scenes}/*_B04.tif')})


def encode(refl):
    """Reflectance -> the sRGB byte that the ground shader turns back into it (inverse of its curve: 1.13 power, 1.75 gain, soft shoulder)."""
    A = np.clip(refl, 0.002, 0.80)
    raw = A / (1.24 - 0.82 * A)
    lin = np.clip((raw / 1.75) ** (1 / 1.13), 0, 1)
    return np.where(lin <= 0.0031308, lin * 12.92, 1.055 * lin ** (1 / 2.4) - 0.055)


def warp(path, bbox, tf, n, bands=(1,), how=Resampling.cubic):
    with rasterio.open(path) as d:
        b = transform_bounds(LOCAL, d.crs, *bbox)
        m = 30 * abs(d.transform.a) if d.crs.is_projected else 0.003
        b = (max(b[0] - m, d.bounds.left), max(b[1] - m, d.bounds.bottom), min(b[2] + m, d.bounds.right), min(b[3] + m, d.bounds.top))
        if b[2] - b[0] <= 3 * abs(d.transform.a) or b[3] - b[1] <= 3 * abs(d.transform.e):
            return None, None
        w = from_bounds(*b, d.transform).round_offsets().round_lengths()
        src = d.read(list(bands), window=w).astype('float32')
        out = np.zeros((len(bands), n, n), 'float32')
        reproject(src, out, src_transform=d.window_transform(w), src_crs=d.crs, dst_transform=tf, dst_crs=LOCAL, resampling=how, src_nodata=None, init_dest_nodata=False)
        edge = None
        if how == Resampling.cubic:  # how far inside this scene each pixel lies, for a soft join
            X, Y = np.meshgrid(tf.c + (np.arange(0, n, 32) + .5) * tf.a, tf.f + (np.arange(0, n, 32) + .5) * tf.e)
            from rasterio.warp import transform
            px, py = transform(LOCAL, d.crs, X.ravel(), Y.ravel())
            px, py = np.array(px), np.array(py)
            e = np.minimum(np.minimum(px - d.bounds.left, d.bounds.right - px), np.minimum(py - d.bounds.bottom, d.bounds.top - py)).reshape(X.shape)
            edge = cv2.resize(e.astype('float32'), (n, n), interpolation=cv2.INTER_LINEAR)
    return out, edge


def scene(bbox, tf, n):
    acc = np.zeros((3, n, n), 'float32'); ws = np.zeros((n, n), 'float32')
    for s in NAMES:
        r, edge = warp(f'{a.scenes}/{s}_B04.tif', bbox, tf, n)
        if r is None: continue
        w = np.clip((edge - 60) / 4000, 0, 1) * (r[0] > 0)
        if not (w > 0).any(): continue
        g = GAIN.get(s, [1, 1, 1])
        rgb = [r[0]] + [warp(f'{a.scenes}/{s}_{b}.tif', bbox, tf, n)[0][0] for b in ('B03', 'B02')]
        for k in range(3): acc[k] += w * rgb[k] * g[k] / 10000
        ws += w
    return acc / np.maximum(ws, 1e-6), ws


def render(t):
    tx, ty = t
    west, north = tile_west(tx) - IMG_BORDER * PX, tile_north(ty) + IMG_BORDER * PX
    tf = from_origin(west, north, PX, PX)
    bbox = (west, north - N * PX, west + N * PX, north)
    img, ws = scene(bbox, tf, N)
    holes = float((ws <= 0).mean())
    for then in a.then:
        b, _ = warp(then, bbox, tf, N, (1, 2, 3, 4, 5), Resampling.bilinear)
        if b is not None and b[2].max() > 0:
            new = (cv2.GaussianBlur(cv2.dilate((b[1] > .08).astype('float32'), np.ones((9, 9))), (0, 0), 5)) * (1 - np.clip((cv2.GaussianBlur(b[0], (0, 0), 3) - .25) * 3, 0, 1)) * (b[2] > 0)
            for lon, lat, rad in json.loads(a.keep or '[]'):
                from rasterio.warp import transform
                (kx,), (ky,) = transform('EPSG:4326', LOCAL, [lon], [lat])
                X, Y = np.meshgrid(west + np.arange(N) * PX, north - np.arange(N) * PX)
                new *= np.clip((np.hypot(X - kx, Y - ky) - rad) / 300, 0, 1)
            if new.max() > 0.01:
                old = b[2:5]
                if GRAIN is not None:
                    iy = (int(round(-north / PX)) + np.arange(N)) % GRAIN.shape[0]; ix = (int(round(west / PX)) + np.arange(N)) % GRAIN.shape[1]
                    old = old * GRAIN[np.ix_(iy, ix)]
                img = img * (1 - new) + old * new
    for m in MARKS:
        from rasterio.warp import transform
        (kx,), (ky,) = transform('EPSG:4326', LOCAL, [m['at'][1]], [m['at'][0]])
        pts = np.array([[(kx + e - west) / PX, (north - ky - n_) / PX] for e, n_ in m['line']])
        g = 20 + m['width'] / PX
        if (pts.max(0) < -g).any() or (pts.min(0) > N + g).any(): continue
        k = np.zeros((N, N), 'uint8')
        cv2.polylines(k, [np.round(pts * 16).astype('int32')], False, 255, max(1, round(m['width'] / PX)), cv2.LINE_AA, 4)
        k = cv2.GaussianBlur(k.astype('float32') / 255, (0, 0), .7) * m.get('strength', .75)
        img = img * (1 - k) + np.array(m['colour'], 'float32')[:, None, None] * k
    if a.lake:
        m, _ = warp(a.lake, bbox, tf, N, (1,), Resampling.bilinear)
        if m is not None and m.max() > 0:
            k = np.clip((cv2.GaussianBlur(m[0], (0, 0), 1.5) - .35) / .3, 0, 1)
            img = img * (1 - k) + WATER[:, None, None] * k
    px = (encode(img).transpose(1, 2, 0)[:, :, ::-1] * 255 + .5).astype('uint8')
    _, det = cv2.imencode('.webp', px, [cv2.IMWRITE_WEBP_QUALITY, a.quality])
    _, ov = cv2.imencode('.webp', cv2.resize(px, (NOV, NOV), interpolation=cv2.INTER_AREA), [cv2.IMWRITE_WEBP_QUALITY, max(a.quality, 75)])
    n = write_blob(f'{a.world}/i/i_{tx}_{ty}.js', f'i_{tx}_{ty}', det.tobytes())
    os.makedirs(f'{a.world}/ov_cache', exist_ok=True)
    open(f'{a.world}/ov_cache/{tx}_{ty}.webp', 'wb').write(ov.tobytes())
    return tx, ty, n, holes, float(img.mean())


if __name__ == '__main__':
    todo = [(t['tx'], t['ty']) for t in json.load(open(f'{a.world}/terrain_tiles.json'))['tiles'].values()]
    if a.only: todo = [tuple(map(int, s.split(','))) for s in a.only]
    t0, tot = time.time(), 0
    cv2.setNumThreads(1)
    with mp.Pool(4) as pool:
        for k, (tx, ty, n, h, m) in enumerate(pool.imap_unordered(render, todo), 1):
            tot += n
            if h > 0: print(f'tile {tx},{ty}: {h:.1%} without a picture', flush=True)
            if k % 50 == 0 or len(todo) < 12: print(f'{k}/{len(todo)} {tx},{ty} {n / 1e3:.0f} KB, mean reflectance {m:.3f}, {tot / 1e6:.0f} MB, {time.time() - t0:.0f}s', flush=True)
