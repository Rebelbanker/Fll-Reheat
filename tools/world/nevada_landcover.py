#!/usr/bin/env python3
"""Nevada's own touches on the ground-cover map: Las Vegas and Lake Mead of 1986, and dry lake beds as a class of their own (11).

A dry lake is flat ground (the 64 m heights differ by less than half a degree over 200 m), bare or nearly so, and brighter in red than 0.33.
Usage: nevada_landcover.py <world_dir> <mead86.tif> <then_vegas.tif> ... (after build_landcover.py and build_imagery_s2.py)
"""
import base64, json, os, sys, zlib
import cv2, numpy as np, rasterio
from multiprocessing import Pool
from rasterio.transform import from_origin
from rasterio.warp import Resampling, reproject
from scipy import ndimage as ni
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import IMG_BORDER, LOCAL, TILE_M, load_tile_heights, read_blob, tile_north, tile_west
from build_landcover import CELLS, CELL_M, pack
world, lake, *then = sys.argv[1:]
PLAYA = 11


def warp(path, band, tx, ty, how=Resampling.bilinear):
    z = np.zeros((CELLS, CELLS), 'float32')
    with rasterio.open(path) as d:
        reproject(rasterio.band(d, band), z, dst_transform=from_origin(tile_west(tx), tile_north(ty), CELL_M, CELL_M), dst_crs=LOCAL, resampling=how, init_dest_nodata=False)
    return z


def one(t):
    tx, ty = t
    f = f'{world}/lc_cache/{tx}_{ty}.bin'
    d = np.frombuffer(zlib.decompress(open(f, 'rb').read()), 'u1').reshape(CELLS, CELLS)
    q = np.cumsum(d, axis=1, dtype='uint32').astype('uint8'); cls, rest = q & 15, q & 240
    cls[(cls == PLAYA) | (cls == 0)] = 3
    h = load_tile_heights(world, tx, ty)
    im = cv2.imdecode(np.frombuffer(read_blob(f'{world}/i/i_{tx}_{ty}.js'), 'u1'), 1)[IMG_BORDER:-IMG_BORDER, IMG_BORDER:-IMG_BORDER]
    s = cv2.resize(im, (CELLS, CELLS), interpolation=cv2.INTER_AREA).astype('float32') / 255
    lin = np.where(s <= .04045, s / 12.92, ((s + .055) / 1.055) ** 2.4); raw = 1.75 * lin ** 1.13; refl = raw / (raw * .82 + 1) * 1.24
    rough = cv2.resize((ni.maximum_filter(h, 3) - ni.minimum_filter(h, 3)).astype('float32'), (CELLS, CELLS), interpolation=cv2.INTER_LINEAR)
    for p in then:
        new = warp(p, 2, tx, ty); old = warp(p, 1, tx, ty)
        m = (new > .2) & (old < .5) & (cls != 10); rest[m] = 0; cls[m] = np.where(refl[..., 2][m] > .27, 3, 6)
    m = ni.binary_opening((refl[..., 2] > .33) & (rough < 1.6) & np.isin(cls, (1, 3, 5, 6, 2, 10, 0)), iterations=2)
    lab, n = ni.label(m)
    if n: m = np.isin(lab, 1 + np.flatnonzero(ni.sum(m, lab, range(1, n + 1)) > 350))
    cls[m] = PLAYA; rest[m] = 0
    k = warp(lake, 1, tx, ty) > .5; cls[k] = 10; rest[k] = 0
    b = pack((cls | rest).astype('uint8')); open(f, 'wb').write(b)
    return f'{tx}_{ty}', len(b), int(m.sum()), int(k.sum()), np.bincount(cls.ravel(), minlength=12)


if __name__ == '__main__':
    meta = json.load(open(f'{world}/lc_tiles.json')); c = 0
    with Pool(4) as p:
        for k, n, a, b, h in p.imap_unordered(one, [(t['tx'], t['ty']) for t in meta['tiles'].values()], 8): meta['tiles'][k]['bytes'] = n; c = c + h
    json.dump(meta, open(f'{world}/lc_tiles.json', 'w')); print('km2 by class', dict(enumerate((c * .0004).round().astype(int).tolist())))
