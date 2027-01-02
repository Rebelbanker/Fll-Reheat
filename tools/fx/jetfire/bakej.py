"""bakej.py SIMDIR CONTENTDIR : loop of 32 frames (the last 8 blended into the first 8), 512 x 128 each, 4 across -> jetfire.bin (BC7, two pictures, mips, zlib)"""
from scipy.ndimage import gaussian_filter
import sys, json, zlib, numpy as np; from pathlib import Path; from concurrent.futures import ProcessPoolExecutor
from look import load; from lookj import picture, W, H
d = Path(sys.argv[1]); out = Path(sys.argv[2]); info = json.load(open(d / 'info.json')); N = 32; X = info['frames'] - N
def one(i):
    p = np.array(picture(load(d, i, info), info, flameK=.62), np.float32)
    # Faint heat is smoothed (after dark it is all there is to see, and single picture points would show) and kept as its square root, which loses less of it.
    w = np.clip(p[1] / .35, 0, 1); p[1] = np.sqrt((p[1] * w + gaussian_filter(p[1], (1.6, 3.2)) * (1 - w)).clip(0, 1)); return p
if __name__ == '__main__':
    with ProcessPoolExecutor(4) as ex: P = np.array(list(ex.map(one, range(info['frames']))))
    for i in range(X):
        w = (i + .5) / X; w = w * w * (3 - 2 * w); P[i] = P[i] * w + P[i + N] * (1 - w)
    A = [np.zeros((8 * H, 4 * W, 4), np.uint8) for _ in range(2)]
    for a in A: a[..., 3] = 255
    for i in range(N):
        r, c = divmod(i, 4); s = (slice(r * H, (r + 1) * H), slice(c * W, (c + 1) * W))
        for k in range(3): A[0][s][..., k] = P[i][k] * 255 + .5; A[1][s][..., k] = P[i][3 + k] * 255 + .5
    from PIL import Image; import etcpak
    Image.fromarray(A[0][..., :3]).save('/tmp/jetfire.png')
    par = etcpak.BC7CompressBlockParams(); par.m_uber_level = 2; par.m_perceptual = False; raw = b''; L = [im.copy() for im in A]
    for l in range(5):
        for j in range(2):
            raw += etcpak.compress_bc7(np.ascontiguousarray(L[j]).tobytes(), L[j].shape[1], L[j].shape[0], par); q = L[j].astype(np.uint16); L[j] = ((q[0::2, 0::2] + q[1::2, 0::2] + q[0::2, 1::2] + q[1::2, 1::2] + 2) >> 2).astype(np.uint8)
    (out / 'jetfire.bin').write_bytes(zlib.compress(raw, 9)); print(len(raw) / 2**20, 'MB chip', (out / 'jetfire.bin').stat().st_size / 2**20, 'MB file', 'heat', P[:, 1].max(), P[:, 1].mean(0).max())
