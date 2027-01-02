# The Low graphics level's own copies of the four biggest pictures (half the width and height, a quarter of the memory).
# Each half picture is what the graphics chip itself would show one size down: 2 x 2 pixels averaged, colours as light, not as stored numbers.
# Run again after changing one of the originals:  python3 tools/assets/make_half_atlases.py
import os
import numpy as np
from PIL import Image

Image.MAX_IMAGE_PIXELS = None
HERE = os.path.join(os.path.dirname(os.path.abspath(__file__)), '../../content/textures')
for name, srgb, quality in [('flora-color', True, 88), ('flora-detail', False, 92), ('arch-atlas-color', True, 88), ('arch-atlas-detail', False, 92)]:
    a = np.asarray(Image.open(f'{HERE}/{name}.webp')).astype(np.float32) / 255
    if srgb:
        rgb = a[..., :3]
        a = a.copy()
        a[..., :3] = np.where(rgb <= 0.04045, rgb / 12.92, ((rgb + 0.055) / 1.055) ** 2.4)
    h, w, c = a.shape
    a = a.reshape(h // 2, 2, w // 2, 2, c).mean(axis=(1, 3))
    if srgb:
        rgb = a[..., :3]
        a[..., :3] = np.where(rgb <= 0.0031308, rgb * 12.92, 1.055 * rgb ** (1 / 2.4) - 0.055)
    out = f'{HERE}/{name}-half.webp'
    Image.fromarray(np.round(a * 255).astype(np.uint8)).save(out, quality=quality, method=6, exact=True, alpha_quality=100)
    print(name, os.path.getsize(out) // 1024, 'KB')
