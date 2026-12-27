"""Makes the graphics-chip-ready copies of the ground pictures: world/mat/<layer>_a7.js and _b7.js (BC7 with all mip levels, zlib, __sf2w wrapper).

    pip install numpy etcpak && python3 tools/assets/pack_bc7.py [world/mat] [layer ...]

Reads the plain <layer>_a.js / _b.js files that tools/assets/pack.ts writes; run it after pack.ts. The game loads these where the graphics chip can
read BC7 (every Mac and PC card) and the plain ones elsewhere. A quarter of the memory, and the files are under half the size.
A second version of a material that has no pictures of its own (snow-v2) is the first one turned half round, as src/render/materialArray.ts does.
Mip levels are 2 x 2 averages of the stored bytes, the same as the graphics chip makes for the plain pictures.
"""
import base64, sys, zlib
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import etcpak
import numpy as np


# Materials with a second version (MATERIAL_VARIANT_LAYERS in src/render/materialArray.ts).
VARIED = ['basalt', 'moss-lava', 'pahoehoe', 'heath', 'grass', 'snow']


def read_js(path: Path) -> bytes:
    text = path.read_text()
    return zlib.decompress(base64.b64decode(text[text.index('","') + 3 : text.rindex('"')]))


def levels(img: np.ndarray) -> list[np.ndarray]:
    out = [img]
    while out[-1].shape[0] > 1:
        p = out[-1].astype(np.uint16)
        out.append(((p[0::2, 0::2] + p[1::2, 0::2] + p[0::2, 1::2] + p[1::2, 1::2] + 2) >> 2).astype(np.uint8))
    return out


def params(kind: str) -> etcpak.BC7CompressBlockParams:
    p = etcpak.BC7CompressBlockParams()
    p.m_uber_level = 4
    if kind == 'b':  # normal X, Y, roughness, occlusion: four unrelated numbers, the slopes matter most
        p.m_perceptual = False
        p.m_weights = [2, 2, 1, 1]
    return p


def pack(job: tuple[str, bool]) -> str:
    path, turned = Path(job[0]), job[1]
    raw = read_js(path)
    n = int((len(raw) // 4) ** 0.5)
    p = params(path.stem[-1])
    parts = []
    top = np.frombuffer(raw, np.uint8).reshape(n, n, 4)
    if turned:
        top = top[::-1, ::-1].copy()
        if path.stem[-1] == 'b':
            top[..., :2] = 255 - top[..., :2]  # the slopes turn with the picture
        path = path.with_name(f'{path.stem[:-2]}-v2{path.stem[-2:]}.js')
    for img in levels(top):
        s = img.shape[0]
        if s < 4:  # a block is 4 x 4 pixels: the smallest levels repeat theirs
            img = np.tile(img, (4 // s, 4 // s, 1))
        parts.append(etcpak.compress_bc7(np.ascontiguousarray(img).tobytes(), img.shape[1], img.shape[0], p))
    key = f'{path.stem}7'
    (path.parent / f'{key}.js').write_text(f'__sf2w("{key}","{base64.b64encode(zlib.compress(b"".join(parts), 9)).decode()}");\n')
    return f'{key}: {sum(map(len, parts)) / 2**20:.1f} MB on the chip, file {(path.parent / f"{key}.js").stat().st_size / 2**20:.1f} MB'


if __name__ == '__main__':
    folder = Path(sys.argv[1] if len(sys.argv) > 1 else 'world/mat')
    only = sys.argv[2:]
    jobs = [(str(f), False) for f in sorted(folder.glob('*_[ab].js'))]
    jobs += [(str(folder / f'{m}_{k}.js'), True) for m in VARIED for k in 'ab' if not (folder / f'{m}-v2_{k}.js').exists()]
    jobs = [j for j in jobs if not only or Path(j[0]).stem[:-2] in only]
    with ProcessPoolExecutor() as ex:
        for line in ex.map(pack, jobs):
            print(line, flush=True)
