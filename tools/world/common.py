"""Shared grid and file-format rules for the whole-Iceland world data.

Everything lives in one local plane (azimuthal equidistant, true north up) centred on Keflavik airport, the same frame the
sim already uses: x east, y north, metres. The plane is cut into square tiles. Tile (tx, ty): tx counts east from the western
edge, ty counts SOUTH from the northern edge (row 0 is the north row, like the older Keflavik height file).

Why these numbers:
- 12.8 km tiles: small enough to stream one in a blink, big enough that the whole country is only about 650 land tiles.
- 64 m height posts (200 cells per tile) match the terrain Alex already flies over; the coarse grid is exactly 4x coarser so
  its posts land on tile corners and every LOD level lines up.
- Every data file is a tiny .js file that calls __sf2w("key", "base64"). A script tag can load a .js file from disk when the
  game page is double-clicked (file://), where fetch() of a data file is blocked. Same code path in the dev server.
"""
import base64
import os
import zlib

import numpy as np
from pyproj import CRS, Transformer

ORIGIN_LAT, ORIGIN_LON = 63.9850, -22.6056
LOCAL = CRS.from_proj4(f"+proj=aeqd +lat_0={ORIGIN_LAT} +lon_0={ORIGIN_LON} +x_0=0 +y_0=0 +datum=WGS84 +units=m +no_defs")

TILE_M = 12800.0
X0 = -102400.0  # west edge of tile column 0, metres
Y1 = 307200.0  # north edge of tile row 0, metres
NX, NY = 43, 31

POST_M = 64.0
POSTS = 201  # posts per tile side: 200 cells plus the shared far edge
COARSE_M = 256.0
COARSE_CELLS = 50  # coarse cells per tile side (12800 / 256)

# Height quantisation: 16-bit, 5 cm steps, offset so sea-floor noise below zero still fits. Range -100 m to 3176 m.
H_OFFSET, H_STEP = 100.0, 0.05

IMG_PX = 1536  # detail photo pixels across one tile (8.3 m per pixel: as sharp as the Sentinel-2 source, which is about 8.4 m per pixel here)
IMG_BORDER = 6  # extra pixels each side (50 m): neighbouring tiles blend without a seam line, and the 6x smaller overview lines up exactly
OV_PX = 256  # overview photo pixels across one tile (50 m per pixel)

WORLD_DIR = os.environ.get("SF2_WORLD_DIR", "world")


def tile_west(tx: int) -> float:
    return X0 + tx * TILE_M


def tile_north(ty: int) -> float:
    return Y1 - ty * TILE_M


def to_latlon() -> Transformer:
    return Transformer.from_crs(LOCAL, "EPSG:4326", always_xy=True)


def from_latlon() -> Transformer:
    return Transformer.from_crs("EPSG:4326", LOCAL, always_xy=True)


def js_blob(key: str, data: bytes) -> str:
    return f'__sf2w("{key}","{base64.b64encode(data).decode()}");\n'


def write_blob(path: str, key: str, data: bytes) -> int:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    text = js_blob(key, data)
    with open(path, "w") as f:
        f.write(text)
    return len(text)


def pack_heights(h: np.ndarray) -> bytes:
    """Metres -> 16-bit, then each value minus its left neighbour (wraps modulo 65536), then zlib. Smooth ground compresses well."""
    q = np.clip(np.round((h.astype("float64") + H_OFFSET) / H_STEP), 0, 65535).astype("<u2")
    d = q.copy()
    d[:, 1:] = (q[:, 1:].astype("int32") - q[:, :-1].astype("int32")).astype("<u2")
    return zlib.compress(d.tobytes(), 9)


def unpack_heights(blob: bytes, rows: int, cols: int) -> np.ndarray:
    d = np.frombuffer(zlib.decompress(blob), dtype="<u2").reshape(rows, cols).astype("uint32")
    q = np.cumsum(d, axis=1, dtype="uint64") & 0xFFFF
    return q.astype("float64") * H_STEP - H_OFFSET


def read_blob(path: str) -> bytes:
    """Inverse of write_blob: the bytes inside a __sf2w("key","base64"); file."""
    text = open(path).read()
    start = text.index('","') + 3
    return base64.b64decode(text[start : text.rindex('"')])


def load_tile_heights(world_dir: str, tx: int, ty: int):
    """Decoded 201x201 height posts of a tile in metres, or None if the tile is all sea (no file)."""
    path = f"{world_dir}/h/h_{tx}_{ty}.js"
    if not os.path.exists(path):
        return None
    return unpack_heights(read_blob(path), POSTS, POSTS)
