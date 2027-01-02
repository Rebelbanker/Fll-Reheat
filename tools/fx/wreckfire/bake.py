"""bake.py SIMDIR CONTENTDIR : loop of 64 frames (the last 12 are blended into the first 12) -> fires.bin (BC7, two pictures, mips, zlib) and fires.json"""
import sys, json, zlib, numpy as np; from pathlib import Path; from concurrent.futures import ProcessPoolExecutor
from look import load, picture, CELL
d = Path(sys.argv[1]); out = Path(sys.argv[2]); info = json.load(open(d / 'info.json')); SPAN = 10.; N = 64; X = info['frames'] - N
def one(i): return np.array(picture(load(d, i, info), info, SPAN), np.float32)
if __name__ == '__main__':
    with ProcessPoolExecutor(4) as ex: P = np.array(list(ex.map(one, range(info['frames']))))
    for i in range(X):
        w = (i + .5) / X; w = w * w * (3 - 2 * w); P[i] = P[i] * w + P[i + N] * (1 - w)
    A = [np.zeros((8 * CELL, 8 * CELL, 4), np.uint8) for _ in range(2)]
    for a in A: a[..., 3] = 255
    for i in range(N):
        r, c = divmod(i, 8); s = (slice(r * CELL, (r + 1) * CELL), slice(c * CELL, (c + 1) * CELL))
        for k in range(3): A[0][s][..., k] = P[i][k] * 255 + .5; A[1][s][..., k] = P[i][3 + k] * 255 + .5
    from PIL import Image; import etcpak
    Image.fromarray(A[0][..., :3]).save('/home/claude/fire/one.png'); Image.fromarray(A[1][..., :3]).save('/home/claude/fire/two.png')
    par = etcpak.BC7CompressBlockParams(); par.m_uber_level = 2; par.m_perceptual = False; raw = b''; L = [im.copy() for im in A]
    for l in range(6):
        for j in range(2):
            raw += etcpak.compress_bc7(np.ascontiguousarray(L[j]).tobytes(), L[j].shape[1], L[j].shape[0], par); q = L[j].astype(np.uint16); L[j] = ((q[0::2, 0::2] + q[1::2, 0::2] + q[0::2, 1::2] + q[1::2, 1::2] + 2) >> 2).astype(np.uint8)
    (out / 'fires.bin').write_bytes(zlib.compress(raw, 9)); (out / 'fires.json').write_text(json.dumps(dict(span=SPAN, dt=info['dt'], rise=6)) + '\n')
    print(len(raw) / 2**20, 'MB chip', (out / 'fires.bin').stat().st_size / 2**20, 'MB file', 'peak heat', P[:, 1].max(), 'mean top cover', P[:, 0, :30].mean())
