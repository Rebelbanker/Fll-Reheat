#!/usr/bin/env python3
"""Download Iceland's own forest maps (Copernicus High Resolution Layers, served by the Natural Science Institute of Iceland
through the National Land Survey WMS) and decode them to plain number grids.

  Tree_Cover_Density   0..100 percent canopy cover, 20 m pixels
  Dominant_Leaf_Type   0 none, 1 broadleaved (birch, willow, poplar), 2 coniferous (spruce, pine, larch)

The server only hands out coloured pictures, so every picture is decoded back to numbers with the layer's own legend
(GetLegendGraphic gives one colour swatch per value). Output is two memory-mapped grids in the Icelandic Lambert projection
(EPSG:5325) at 20 m, plus a small JSON with the grid origin: <out>/tcd.u8, <out>/dlt.u8, <out>/grid.json.

Usage: python3 tools/world/fetch_forest.py <out_dir>
License: free to use with attribution (https://www.natt.is/en/resources/open-data), Copernicus Land Monitoring Service HRL Forest.
"""
import io
import json
import os
import ssl
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor

import numpy as np
from PIL import Image
from pyproj import Transformer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import LOCAL, NX, NY, TILE_M, X0, Y1  # noqa: E402

WMS = "https://gis.lmi.is/geoserver/High_Resolution_Layer/wms"
PIXEL_M = 20.0
BLOCK_PX = 4096
CTX = ssl.create_default_context(cafile=os.environ.get("SSL_CERT_FILE", "/root/.ccr/ca-bundle.crt"))


def get(url: str, tries: int = 4) -> bytes:
    for i in range(tries):
        try:
            return urllib.request.urlopen(url, timeout=180, context=CTX).read()
        except Exception as e:  # noqa: BLE001
            if i == tries - 1:
                raise
            print("retry", e, flush=True)
            time.sleep(3 * (i + 1))
    raise RuntimeError("unreachable")


def tcd_palette() -> np.ndarray:
    """RGB swatch of every value 0..100 from the layer's legend (21+23 pixel pitch, swatch at x=4)."""
    leg = np.array(Image.open(io.BytesIO(get(f"{WMS}?service=WMS&version=1.3.0&request=GetLegendGraphic&layer=Tree_Cover_Density&format=image/png"))).convert("RGB"))
    return np.array([leg[23 * v + 10, 4] for v in range(101)], dtype="int32")


def decode(img: Image.Image, palette: np.ndarray, values: np.ndarray) -> np.ndarray:
    rgb = np.array(img.convert("RGB"))
    key = (rgb[..., 0].astype("int32") << 16) | (rgb[..., 1].astype("int32") << 8) | rgb[..., 2].astype("int32")
    u, inv = np.unique(key.ravel(), return_inverse=True)
    ur = np.stack([(u >> 16) & 255, (u >> 8) & 255, u & 255], axis=1)
    d = ((ur[:, None, :] - palette[None, :, :]) ** 2).sum(axis=2)
    nearest = d.argmin(axis=1)
    out = values[nearest]
    out = np.where(d.min(axis=1) > 60, 0, out)  # anything that is not a legend colour (background grey, no-data) means no trees
    return out[inv].reshape(key.shape).astype("uint8")


def main(out: str) -> None:
    os.makedirs(out, exist_ok=True)
    to_isn = Transformer.from_crs(LOCAL, "EPSG:5325", always_xy=True)
    s = np.linspace(0, 1, 60)
    xs = np.concatenate([X0 + s * NX * TILE_M] * 2 + [np.full_like(s, X0), np.full_like(s, X0 + NX * TILE_M)])
    ys = np.concatenate([np.full_like(s, Y1), np.full_like(s, Y1 - NY * TILE_M), Y1 - s * NY * TILE_M, Y1 - s * NY * TILE_M])
    px, py = to_isn.transform(xs, ys)
    block_m = BLOCK_PX * PIXEL_M
    west = np.floor((px.min() - 1000) / block_m) * block_m
    south = np.floor((py.min() - 1000) / block_m) * block_m
    nbx = int(np.ceil((px.max() + 1000 - west) / block_m))
    nby = int(np.ceil((py.max() + 1000 - south) / block_m))
    w, h = nbx * BLOCK_PX, nby * BLOCK_PX
    north = south + nby * block_m
    print(f"grid {w} x {h} px, {nbx} x {nby} blocks, west {west} north {north}", flush=True)
    json.dump({"west": west, "north": north, "pixelM": PIXEL_M, "w": w, "h": h, "crs": "EPSG:5325"}, open(f"{out}/grid.json", "w"))
    pal = tcd_palette()
    tcd = np.lib.format.open_memmap(f"{out}/tcd.npy", mode="w+", dtype="uint8", shape=(h, w))
    dlt = np.lib.format.open_memmap(f"{out}/dlt.npy", mode="w+", dtype="uint8", shape=(h, w))
    dlt_pal = np.array([[240, 240, 240], [70, 158, 74], [28, 92, 36]], dtype="int32")
    dlt_val = np.array([0, 1, 2], dtype="uint8")
    tcd_val = np.arange(101, dtype="uint8")

    def one(bxy):
        bx, by = bxy
        x0, y1 = west + bx * block_m, north - by * block_m
        qs = f"service=WMS&version=1.3.0&request=GetMap&styles=&crs=EPSG:5325&bbox={x0},{y1 - block_m},{x0 + block_m},{y1}&width={BLOCK_PX}&height={BLOCK_PX}&format=image/png&transparent=false"
        a = decode(Image.open(io.BytesIO(get(f"{WMS}?{qs}&layers=Tree_Cover_Density"))), pal, tcd_val)
        b = decode(Image.open(io.BytesIO(get(f"{WMS}?{qs}&layers=Dominant_Leaf_Type"))), dlt_pal, dlt_val)
        tcd[by * BLOCK_PX : (by + 1) * BLOCK_PX, bx * BLOCK_PX : (bx + 1) * BLOCK_PX] = a
        dlt[by * BLOCK_PX : (by + 1) * BLOCK_PX, bx * BLOCK_PX : (bx + 1) * BLOCK_PX] = b
        return bx, by, int((a > 0).sum())

    t0 = time.time()
    jobs = [(bx, by) for by in range(nby) for bx in range(nbx)]
    done = 0
    with ThreadPoolExecutor(4) as ex:
        for bx, by, n in ex.map(one, jobs):
            done += 1
            print(f"block {bx},{by}: {n} tree pixels  ({done}/{len(jobs)}, {time.time() - t0:.0f}s)", flush=True)
    tcd.flush()
    dlt.flush()
    print("done", flush=True)


if __name__ == "__main__":
    main(sys.argv[1])
