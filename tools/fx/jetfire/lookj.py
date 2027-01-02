"""lookj.py SIMDIR OUT [frames]: fast-air fire, side view 16 x 4 m -> 512 x 128"""
import sys, json, numpy as np; from pathlib import Path
from scipy.ndimage import map_coordinates, gaussian_filter
from look import load, planes, shade
W, H = 512, 128
def picture(a, info, **k):
    h = info['voxel']; p = planes(a, h, **k); lo = info['lo']
    X = lo[0] * 0 + (np.arange(W) + .5) / W * 16 / h - .5; Z = (info['n'][1] * h / 2 + 2 - (np.arange(H) + .5) / H * 4) / h - .5
    A, B = np.meshgrid(X, Z); solid = np.maximum(gaussian_filter(p[0], 2.5), 1e-4); out = []
    for i, c in enumerate(p):
        if i >= 2: c = np.where(p[0] > .02, c, gaussian_filter(c * p[0], 2.5) / solid)
        out.append(map_coordinates(c, [A, B], order=3, mode='constant' if i < 2 else 'nearest').clip(0, 1))
    x = (np.arange(W) + .5) / W; y = (np.arange(H) + .5) / H
    s = lambda v: np.clip(v, 0, 1) ** 2 * (3 - 2 * np.clip(v, 0, 1))
    m = np.outer(s((.5 - np.abs(y - .5)) * 9), s((1 - x) * 3.5) * s(x * 40)); out[0] *= m; out[1] *= m
    return out
if __name__ == '__main__':
    from PIL import Image
    d = Path(sys.argv[1]); info = json.load(open(d / 'info.json')); fr = [int(x) for x in sys.argv[3:]] or range(info['frames'])
    R = []
    for i in fr:
        p = picture(load(d, i, info), info, flameK=.62); R += [shade(p), shade(p, (.02, .025, .04))]
    Image.fromarray(np.concatenate(R)).save(sys.argv[2])
