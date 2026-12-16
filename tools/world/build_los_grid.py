"""Write world/coarsemax.js: the country-wide 256 m height grid in which each post keeps the HIGHEST ground of the fine 64 m tiles within
128 m of it (the 5 x 5 fine posts centred on it), never lower than the ordinary coarse post there. Line of sight uses it where no fine tile is
loaded, so a far ridge is never shaved down by averaging and a far radar cannot see through a hill that is really there
(claude/WEAPONS-PLAN.md section 3; src/world/losTerrain.ts).

    python3 tools/world/build_los_grid.py /path/to/world

Needs only numpy (not pyproj or rasterio): it reads index.js, coarse.js and h/*.js and writes coarsemax.js in the same packing as coarse.js
(16-bit steps, each value stored as the difference from its left neighbour, then zlib), with heights rounded UP so it stays an upper bound.
"""
import base64
import json
import os
import sys
import time
import zlib

import numpy as np


def read_blob(path):
    text = open(path).read()
    start = text.index('","') + 3
    return base64.b64decode(text[start:text.rindex('"')])


def write_blob(path, key, data):
    with open(path, "w") as f:
        f.write(f'__sf2w("{key}","{base64.b64encode(data).decode()}");\n')


def unpack(blob, rows, cols, h_step, h_offset):
    d = np.frombuffer(zlib.decompress(blob), dtype="<u2").reshape(rows, cols).astype("uint32")
    q = np.cumsum(d, axis=1, dtype="uint64") & 0xFFFF
    return q.astype("float64") * h_step - h_offset


def pack_up(h, h_step, h_offset):
    """Like tools/world/common.py pack_heights, but rounding up, so the packed grid is never below the heights given."""
    q = np.clip(np.ceil((h.astype("float64") + h_offset) / h_step - 1e-9), 0, 65535).astype("<u2")
    d = q.copy()
    d[:, 1:] = (q[:, 1:].astype("int32") - q[:, :-1].astype("int32")).astype("<u2")
    return zlib.compress(d.tobytes(), 9)


def main(world):
    t0 = time.time()
    index = json.loads(read_blob(f"{world}/index.js"))
    nx, ny, posts = index["nx"], index["ny"], index["posts"]
    cells = index["coarseCells"]
    ratio = index["coarseM"] / index["postM"]
    assert abs(ratio - round(ratio)) < 1e-9, "the coarse spacing must be a whole number of fine spacings"
    ratio = int(round(ratio))
    half = ratio // 2  # fine posts either side of a coarse post (128 m / 64 m = 2)
    h_step, h_offset = index["hStep"], index["hOffset"]
    rows_c, cols_c = ny * cells + 1, nx * cells + 1
    coarse = unpack(read_blob(f"{world}/coarse.js"), rows_c, cols_c, h_step, h_offset)
    upper = coarse.copy()
    tile_c = posts - 1  # fine cells per tile (200)
    assert tile_c == cells * ratio, "fine and coarse grids must line up at the tile edges"
    done = 0
    for key in index["tiles"]:
        tx, ty = map(int, key.split("_"))
        path = f"{world}/h/h_{tx}_{ty}.js"
        if not os.path.exists(path):
            continue
        fine = unpack(read_blob(path), posts, posts, h_step, h_offset)
        # Pad by `half` posts with edge values, then the max over each (2 half + 1)^2 window centred on every coarse post of the tile.
        padded = np.pad(fine, half, mode="edge")
        win = None
        for dr in range(2 * half + 1):
            for dc in range(2 * half + 1):
                sl = padded[dr:dr + posts:ratio, dc:dc + posts:ratio]
                win = sl if win is None else np.maximum(win, sl)
        r0, c0 = ty * cells, tx * cells
        block = upper[r0:r0 + cells + 1, c0:c0 + cells + 1]
        upper[r0:r0 + cells + 1, c0:c0 + cells + 1] = np.maximum(block, win)
        done += 1
    upper = np.maximum(upper, 0.0)
    write_blob(f"{world}/coarsemax.js", "coarsemax", pack_up(upper, h_step, h_offset))
    raised = upper - np.maximum(coarse, 0.0)
    print(f"coarsemax.js written from {done} fine tiles in {time.time() - t0:.0f}s: {rows_c} x {cols_c} posts, "
          f"raised by up to {raised.max():.0f} m (mean {raised[raised > 0].mean() if (raised > 0).any() else 0:.1f} m where raised), "
          f"{os.path.getsize(f'{world}/coarsemax.js') / 1e6:.1f} MB")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "world")
