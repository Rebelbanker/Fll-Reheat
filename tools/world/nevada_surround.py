"""The land round the edge of the Nevada map, for the horizon: coarse real heights and one picture, drawn by src/render/apron.ts.

    python3 tools/world/nevada_surround.py packs/nevada-1986/world ~/nv/cache

Writes apron.js (heights every 640 m) and apron_i.js (one WebP), 190 km out from the map on every side.
Heights: USGS 3DEP 1/3 arc-second (public domain). Picture: the ESA WorldCover 2021 Sentinel-2 yearly composite (CC BY 4.0), its colours matched to the map's own.
Needs the map built first (ov_cache or i/), with SF2_THEATER_JSON set.
"""
import json, os, sys, zlib
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import cv2
import numpy as np
import rasterio
from rasterio.enums import Resampling
from scipy.ndimage import map_coordinates

sys.path.insert(0, str(Path(__file__).parent))
from common import NX, NY, TILE_M, X0, Y1, read_blob, to_latlon, write_blob

MARGIN, POST, IMG = 192_000, 640, 2048
W, C = Path(sys.argv[1]), Path(sys.argv[2])
os.environ.update(GDAL_DISABLE_READDIR_ON_OPEN='EMPTY_DIR', GDAL_HTTP_MULTIPLEX='YES', GDAL_HTTP_MAX_RETRY='5', GDAL_HTTP_RETRY_DELAY='2', CPL_VSIL_CURL_ALLOWED_EXTENSIONS='.tif')
x0, y1 = X0 - MARGIN, Y1 + MARGIN
w, h = NX * TILE_M + 2 * MARGIN, NY * TILE_M + 2 * MARGIN
LAT0, LAT1, LON0, LON1 = 33, 41, -121, -111
DP, SP = 675, 600  # pixels a degree read from the heights and the pictures


def one(job):
    kind, la, lo = job
    p = C / f'sur_{kind}_{la}_{lo}.npy'
    if p.exists():
        return job, np.load(p)
    try:
        if kind == 'h':
            u = f'/vsicurl/https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/13/TIFF/current/n{la + 1}w{-lo}/USGS_13_n{la + 1}w{-lo}.tif'
            with rasterio.open(u) as d:
                t = d.transform
                n = round(1 / t.a)
                a = d.read(1, window=rasterio.windows.Window(round((lo - t.c) / t.a), round((t.f - la - 1) / -t.e), n, n), out_shape=(DP, DP), resampling=Resampling.average)
                a = np.where(a < -1000, np.nan, a)
        else:
            u = f'/vsicurl/https://esa-worldcover-s2.s3.eu-central-1.amazonaws.com/rgbnir/2021/N{la}/ESA_WorldCover_10m_2021_v200_N{la}W{-lo}_S2RGBNIR.tif'
            with rasterio.open(u) as d:
                a = d.read([1, 2, 3], out_shape=(3, SP, SP), resampling=Resampling.average).astype('f4')
    except rasterio.errors.RasterioIOError as e:
        print(job, e)
        return job, None
    np.save(p, a)
    return job, a


H = np.full(((LAT1 - LAT0) * DP, (LON1 - LON0) * DP), np.nan, 'f4')
S = np.full((3, (LAT1 - LAT0) * SP, (LON1 - LON0) * SP), np.nan, 'f4')
jobs = [(k, la, lo) for k in 'hs' for la in range(LAT0, LAT1) for lo in range(LON0, LON1)]
with ThreadPoolExecutor(16) as ex:
    for (k, la, lo), a in ex.map(one, jobs):
        if a is None:
            continue
        P = DP if k == 'h' else SP
        r, c = (LAT1 - 1 - la) * P, (lo - LON0) * P
        (H[r:r + P, c:c + P] if k == 'h' else S[:, r:r + P, c:c + P])[...] = a
print('missing', np.isnan(H).mean().round(4), np.isnan(S).mean().round(4))
H, S = np.nan_to_num(H), np.nan_to_num(S)
inv = to_latlon()


def sample(a, P, xs, ys):
    X, Y = np.meshgrid(xs, ys)
    lon, lat = inv.transform(X, Y)
    return map_coordinates(a, [(LAT1 - lat) * P - .5, (lon - LON0) * P - .5], order=1, mode='nearest')


nx, ny = round(w / POST) + 1, round(h / POST) + 1
Z = np.maximum(sample(H, DP, x0 + np.arange(nx) * POST, y1 - np.arange(ny) * POST), 2)
q = np.round(Z / 2).astype('i4')
d = np.diff(q, axis=1, prepend=0).astype('<i2')
head = json.dumps({'x0': x0, 'y1': y1, 'postM': POST, 'nx': nx, 'ny': ny, 'step': 2}).encode()
write_blob(str(W / 'apron.js'), 'apron', zlib.compress(len(head).to_bytes(4, 'little') + head + d.tobytes(), 9))

ix, iy = IMG, round(IMG * h / w)
xs, ys = x0 + (np.arange(ix) + .5) * w / ix, y1 - (np.arange(iy) + .5) * h / iy
R = np.stack([sample(S[k], SP, xs, ys) for k in range(3)], -1) / 1e4
# the map's own picture, linear, at the same pixels: what the composite must be multiplied by, per band and brightness
lin = lambda v: np.where(v <= .04045, v / 12.92, ((v + .055) / 1.055) ** 2.4)
own = np.full((iy, ix, 3), np.nan, 'f4')
for ty in range(NY):
    for tx in range(NX):
        im = cv2.imdecode(np.frombuffer(read_blob(str(W / f'i/i_{tx}_{ty}.js')), 'u1'), 1)[6:-6, 6:-6, ::-1]
        a, b = np.searchsorted(xs, [X0 + tx * TILE_M, X0 + (tx + 1) * TILE_M]), np.searchsorted(-ys, [-(Y1 - ty * TILE_M), -(Y1 - (ty + 1) * TILE_M)])
        own[b[0]:b[1], a[0]:a[1]] = cv2.resize(lin(im.astype('f4') / 255), (a[1] - a[0], b[1] - b[0]), interpolation=cv2.INTER_AREA)
m = np.isfinite(own[..., 0]) & (R.min(-1) > .01)
out = np.zeros_like(R)
for k in range(3):
    f = np.polyfit(np.log(R[m][:, k]), np.log(np.maximum(own[m][:, k], 1e-3)), 1)
    out[..., k] = np.exp(np.polyval(f, np.log(np.maximum(R[..., k], .004))))
    print('band', k, 'power', f.round(3), 'left over', np.std(np.log(np.maximum(own[m][:, k], 1e-3)) - np.log(out[m][:, k])).round(3))
keep = np.isfinite(own[..., 0])
out[keep] = own[keep]
void = (R.min(-1) <= .002) & ~keep
srgb = np.where(out <= .0031308, out * 12.92, 1.055 * np.maximum(out, 1e-6) ** (1 / 2.4) - .055)
pic = cv2.inpaint(np.clip(srgb * 255 + .5, 0, 255).astype('u1')[..., ::-1], void.astype('u1'), 5, cv2.INPAINT_TELEA)  # salt flats the composite has no data for
ok, buf = cv2.imencode('.webp', pic, [cv2.IMWRITE_WEBP_QUALITY, 86])
write_blob(str(W / 'apron_i.js'), 'apron_i', buf.tobytes())
cv2.imwrite('/tmp/apron.jpg', cv2.resize(np.clip(srgb * 255 * 1.4, 0, 255).astype('u1')[..., ::-1], None, fx=.6, fy=.6, interpolation=cv2.INTER_AREA))
print(nx, ny, 'heights', os.path.getsize(W / 'apron.js') // 1024, 'KB, picture', len(buf) // 1024, 'KB', 'top', Z.max())
