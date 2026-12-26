#!/usr/bin/env python3
"""
Deterministic PBR texture processor for Nano Banana generated world/environment masters.

Implements:
  - Toroidal seamless tiling with two-band variance-preserving high-pass stitch
  - High-pass de-lighting (mode='wrap') to eliminate macro brightness/lighting gradients
  - Multi-scale Scharr OpenGL NormalGL synthesis
  - Toksvig normal-variance roughness calibration (prevents distant specular shimmer)
  - Multi-radius cavity ambient occlusion & displacement height
  - Botanical chroma-key alpha matting with white-fringe decontamination & 6-pass RGB bleed
  - 4K architectural & botanical 2x2 atlas packing + 2K airfield/road/naval/armor WebP output

Run with: tools/world/.venv/bin/python tools/assets/process_nb_pbr.py --all
"""
from __future__ import annotations

import argparse
import hashlib
import json
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

import numpy as np
from PIL import Image
from scipy.ndimage import binary_dilation, binary_erosion, distance_transform_edt, gaussian_filter, label

ROOT = Path(__file__).resolve().parents[2]
ASSETS_SRC = ROOT / 'assets' / 'src'
CONTENT_TEX = ROOT / 'content' / 'textures'


@dataclass(frozen=True)
class MaterialProfile:
    normal_strength: float = 3.2
    height_invert: bool = False
    height_contrast: float = 1.15
    rough_min: float = 0.72
    rough_max: float = 0.96
    rough_invert: bool = True
    ao_strength: float = 0.55
    toksvig_gain: float = 0.45
    delight_sigma_frac: float = 1 / 6.0
    delight_strength: float = 0.88
    neutral_luma: float | None = None  # For tintable atlases or mean-centered detail maps
    skip_seamless: bool = False


TERRAIN_PROFILES: dict[str, MaterialProfile] = {
    'basalt': MaterialProfile(normal_strength=4.2, height_contrast=1.25, rough_min=0.78, rough_max=0.96, ao_strength=0.65, toksvig_gain=0.50),
    'basalt-v2': MaterialProfile(normal_strength=4.4, height_contrast=1.25, rough_min=0.78, rough_max=0.96, ao_strength=0.65, toksvig_gain=0.50),
    'black-sand': MaterialProfile(normal_strength=1.8, height_contrast=1.10, rough_min=0.76, rough_max=0.94, ao_strength=0.35, toksvig_gain=0.35),
    'cliff': MaterialProfile(normal_strength=4.6, height_contrast=1.30, rough_min=0.78, rough_max=0.96, ao_strength=0.70, toksvig_gain=0.55),
    'grass': MaterialProfile(normal_strength=2.8, height_contrast=1.15, rough_min=0.84, rough_max=0.98, ao_strength=0.50, toksvig_gain=0.40),
    'grass-v2': MaterialProfile(normal_strength=2.9, height_contrast=1.15, rough_min=0.84, rough_max=0.98, ao_strength=0.50, toksvig_gain=0.40),
    'gravel': MaterialProfile(normal_strength=3.6, height_contrast=1.22, rough_min=0.80, rough_max=0.96, ao_strength=0.58, toksvig_gain=0.48),
    'heath': MaterialProfile(normal_strength=3.2, height_contrast=1.20, rough_min=0.84, rough_max=0.98, ao_strength=0.55, toksvig_gain=0.45),
    'heath-v2': MaterialProfile(normal_strength=3.3, height_contrast=1.20, rough_min=0.84, rough_max=0.98, ao_strength=0.55, toksvig_gain=0.45),
    'moss-lava': MaterialProfile(normal_strength=3.8, height_contrast=1.25, rough_min=0.84, rough_max=0.98, ao_strength=0.62, toksvig_gain=0.45),
    'moss-lava-v2': MaterialProfile(normal_strength=4.0, height_contrast=1.25, rough_min=0.84, rough_max=0.98, ao_strength=0.62, toksvig_gain=0.45),
    'snow': MaterialProfile(normal_strength=1.5, height_contrast=1.10, rough_min=0.58, rough_max=0.86, ao_strength=0.25, toksvig_gain=0.30),
    'snow-v2': MaterialProfile(normal_strength=1.6, height_contrast=1.10, rough_min=0.58, rough_max=0.86, ao_strength=0.25, toksvig_gain=0.30),
    'ice': MaterialProfile(normal_strength=2.6, height_contrast=1.20, rough_min=0.28, rough_max=0.62, ao_strength=0.45, toksvig_gain=0.38),
    'wetland': MaterialProfile(normal_strength=2.6, height_contrast=1.15, rough_min=0.78, rough_max=0.95, ao_strength=0.50, toksvig_gain=0.35),
    'farmland': MaterialProfile(normal_strength=2.2, height_contrast=1.08, rough_min=0.84, rough_max=0.97, ao_strength=0.40, toksvig_gain=0.35),
    'pahoehoe': MaterialProfile(normal_strength=3.9, height_contrast=1.25, rough_min=0.74, rough_max=0.94, ao_strength=0.62, toksvig_gain=0.48),
    'pahoehoe-v2': MaterialProfile(normal_strength=4.0, height_contrast=1.25, rough_min=0.74, rough_max=0.94, ao_strength=0.62, toksvig_gain=0.48),
}


def load_rgb(path: Path, size: int) -> np.ndarray:
    im = Image.open(path).convert('RGB')
    if im.size != (size, size):
        im = im.resize((size, size), Image.Resampling.LANCZOS)
    return np.asarray(im, dtype=np.float32) / 255.0


def luma(rgb: np.ndarray) -> np.ndarray:
    return 0.299 * rgb[..., 0] + 0.587 * rgb[..., 1] + 0.114 * rgb[..., 2]


def delight_albedo(rgb: np.ndarray, sigma_frac: float, strength: float, neutral_luma: float | None = None) -> np.ndarray:
    """Strip low-frequency lighting bias while preserving texture contrast and natural hue."""
    h, w, _ = rgb.shape
    sigma = max(16.0, min(h, w) * sigma_frac)
    lum = np.maximum(luma(rgb), 1e-4)
    lum_lo = gaussian_filter(lum, sigma=sigma, mode='wrap')
    target_mean = neutral_luma if neutral_luma is not None else float(np.mean(lum))
    ratio = (target_mean / np.maximum(lum_lo, 1e-4)) ** strength
    out = rgb * ratio[..., None]
    if neutral_luma is not None:
        # Scale gently to exact target mean luminance for tintable/neutral textures
        cur = max(float(np.mean(luma(out))), 1e-4)
        out = out * (neutral_luma / cur)
    return np.clip(out, 0.0, 1.0)


def make_seamless(rgb: np.ndarray) -> np.ndarray:
    """
    Two-band variance-preserving toroidal seamless blend.
    Edges are taken from the continuous center of the image while high-frequency detail
    is variance-normalized so crossfaded regions keep 100% sharpness.
    """
    h, w, _ = rgb.shape
    yy = np.arange(h, dtype=np.float32) / h
    xx = np.arange(w, dtype=np.float32) / w
    wy = 0.5 - 0.5 * np.cos(2.0 * np.pi * yy)
    wx = 0.5 - 0.5 * np.cos(2.0 * np.pi * xx)
    mask = np.clip((wy[:, None] * wx[None, :]) ** 0.65, 0.0, 1.0)[..., None]

    # Slightly break up the diamond contour with low-frequency value noise from the texture itself
    rolled = np.roll(rgb, shift=(h // 2, w // 2), axis=(0, 1))
    sigma_lo = max(12.0, min(h, w) * 0.02)
    a_lo = gaussian_filter(rgb, sigma=(sigma_lo, sigma_lo, 0.0), mode='wrap')
    b_lo = np.roll(a_lo, shift=(h // 2, w // 2), axis=(0, 1))
    a_hi = rgb - a_lo
    b_hi = rolled - b_lo

    denom = np.sqrt(mask * mask + (1.0 - mask) * (1.0 - mask))
    blended = (mask * a_lo + (1.0 - mask) * b_lo) + (mask * a_hi + (1.0 - mask) * b_hi) / np.maximum(denom, 1e-4)
    return np.clip(blended, 0.0, 1.0)


def check_quality(name: str, rgb: np.ndarray) -> None:
    """Log edge continuity and 4x4 quadrant uniformity for anti-repetition QC."""
    seam_x = float(np.mean(np.abs(rgb[:, 0] - rgb[:, -1])))
    seam_y = float(np.mean(np.abs(rgb[0, :] - rgb[-1, :])))
    lum = luma(rgb)
    h, w = lum.shape
    bh, bw = h // 4, w // 4
    q_means = [float(np.mean(lum[r * bh:(r + 1) * bh, c * bw:(c + 1) * bw])) for r in range(4) for c in range(4)]
    q_spread = max(q_means) - min(q_means)
    print(f'  [{name}] mean_lum={np.mean(lum):.3f} quad_spread={q_spread:.4f} seam_dx={seam_x:.4f} seam_dy={seam_y:.4f}')


def scharr_grad(field: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Periodic wrap-around Scharr gradient (d/dx, d/dy with +y down in image space)."""
    p = np.pad(field, 1, mode='wrap')
    gx = (
        3.0 * (p[0:-2, 2:] - p[0:-2, 0:-2])
        + 10.0 * (p[1:-1, 2:] - p[1:-1, 0:-2])
        + 3.0 * (p[2:, 2:] - p[2:, 0:-2])
    ) / 32.0
    gy = (
        3.0 * (p[2:, 0:-2] - p[0:-2, 0:-2])
        + 10.0 * (p[2:, 1:-1] - p[0:-2, 1:-1])
        + 3.0 * (p[2:, 2:] - p[0:-2, 2:])
    ) / 32.0
    return gx, gy


def synthesize_pbr(rgb: np.ndarray, prof: MaterialProfile) -> dict[str, np.ndarray]:
    """Synthesize Displacement, OpenGL NormalGL, Toksvig Roughness, and Multi-Radius AO from de-lit seamless albedo."""
    lum = luma(rgb)
    # Multi-scale height field: combine fine detail + medium structure, suppress ultra-low drift
    lo_broad = gaussian_filter(lum, sigma=max(16.0, lum.shape[0] * 0.08), mode='wrap')
    lo_med = gaussian_filter(lum, sigma=4.0, mode='wrap')
    hi = lum - lo_broad
    med = lo_med - lo_broad
    h_raw = 0.5 + (hi * 0.65 + med * 0.55) * prof.height_contrast
    if prof.height_invert:
        h_raw = 1.0 - h_raw
    height = np.clip(h_raw, 0.0, 1.0)

    # Multi-scale Scharr OpenGL Normal (+X right, +Y up, +Z out)
    h1 = height
    h2 = gaussian_filter(height, sigma=1.8, mode='wrap')
    h3 = gaussian_filter(height, sigma=5.0, mode='wrap')
    gx1, gy1 = scharr_grad(h1)
    gx2, gy2 = scharr_grad(h2)
    gx3, gy3 = scharr_grad(h3)
    gx = (gx1 * 0.55 + gx2 * 0.30 + gx3 * 0.15) * prof.normal_strength
    gy = (gy1 * 0.55 + gy2 * 0.30 + gy3 * 0.15) * prof.normal_strength
    # Image +y is down; OpenGL tangent +y is up, so dh/d(up) = -gy -> normal.y = -(-gy) = +gy?
    # Check: if height rises upward (top pixels brighter than bottom), gy = d(up-to-down)/dy < 0,
    # surface faces DOWN in image (+y down), which is -Y in OpenGL! So normal.y = +gy, normal.x = -gx.
    nx = -gx
    ny = gy
    nz = np.ones_like(nx)
    inv_len = 1.0 / np.sqrt(nx * nx + ny * ny + nz * nz)
    nx *= inv_len
    ny *= inv_len
    nz *= inv_len
    normal_gl = np.stack([nx * 0.5 + 0.5, ny * 0.5 + 0.5, nz * 0.5 + 0.5], axis=-1)

    # Toksvig variance-calibrated roughness
    avg_nx = gaussian_filter(nx, sigma=2.5, mode='wrap')
    avg_ny = gaussian_filter(ny, sigma=2.5, mode='wrap')
    avg_nz = gaussian_filter(nz, sigma=2.5, mode='wrap')
    n_len = np.clip(np.sqrt(avg_nx * avg_nx + avg_ny * avg_ny + avg_nz * avg_nz), 0.0, 1.0)
    toksvig_var = np.clip(1.0 - n_len, 0.0, 1.0)

    h_norm = np.clip((height - np.percentile(height, 2)) / max(float(np.percentile(height, 98) - np.percentile(height, 2)), 1e-4), 0.0, 1.0)
    r_fac = (1.0 - h_norm) if prof.rough_invert else h_norm
    rough_base = prof.rough_min + (prof.rough_max - prof.rough_min) * r_fac
    rough = np.sqrt(np.clip(rough_base * rough_base + toksvig_var * prof.toksvig_gain, 0.0, 1.0))

    # Multi-radius horizon/cavity AO
    occ1 = np.maximum(0.0, gaussian_filter(height, sigma=2.5, mode='wrap') - height)
    occ2 = np.maximum(0.0, gaussian_filter(height, sigma=9.0, mode='wrap') - height)
    occ3 = np.maximum(0.0, gaussian_filter(height, sigma=24.0, mode='wrap') - height)
    cavity = occ1 * 2.4 + occ2 * 1.6 + occ3 * 1.0
    ao = np.clip(1.0 - cavity * prof.ao_strength * 2.2, 0.28, 1.0)

    return {
        'color': rgb,
        'normal': np.clip(normal_gl, 0.0, 1.0),
        'roughness': np.clip(rough, 0.0, 1.0),
        'ao': np.clip(ao, 0.0, 1.0),
        'height': height,
    }


def save_png_rgb(path: Path, arr: np.ndarray) -> str:
    u8 = np.round(np.clip(arr, 0.0, 1.0) * 255.0).astype(np.uint8)
    Image.fromarray(u8, mode='RGB').save(path, 'PNG', optimize=True)
    return hashlib.sha256(path.read_bytes()).hexdigest()


def save_png_gray(path: Path, arr: np.ndarray) -> None:
    u8 = np.round(np.clip(arr, 0.0, 1.0) * 255.0).astype(np.uint8)
    Image.fromarray(u8, mode='L').save(path, 'PNG', optimize=True)


def save_webp(path: Path, arr: np.ndarray, mode: Literal['RGB', 'RGBA', 'L'], quality: int = 92) -> None:
    import io
    path.parent.mkdir(parents=True, exist_ok=True)
    u8 = np.round(np.clip(arr, 0.0, 1.0) * 255.0).astype(np.uint8)
    buf = io.BytesIO()
    Image.fromarray(u8, mode=mode).save(buf, 'WEBP', quality=quality, method=6)
    data = buf.getvalue()
    tmp = path.with_suffix('.webp.tmp')
    tmp.write_bytes(data)
    tmp.replace(path)
    kb = len(data) / 1024.0
    print(f'  wrote {path.relative_to(ROOT)} ({u8.shape[1]}x{u8.shape[0]} {mode}, {kb:.0f} KB)')


def process_terrain_layer(layer: str, size: int) -> str:
    src_dir = ASSETS_SRC / f'nb-{layer}'
    raw_path = src_dir / 'raw_color.png'
    if not raw_path.exists():
        raise FileNotFoundError(f'Missing raw master: {raw_path}')
    prof = TERRAIN_PROFILES[layer]
    rgb = load_rgb(raw_path, size)
    rgb = delight_albedo(rgb, prof.delight_sigma_frac, prof.delight_strength, prof.neutral_luma)
    rgb = make_seamless(rgb)
    check_quality(f'terrain:{layer}', rgb)
    maps = synthesize_pbr(rgb, prof)
    sha = save_png_rgb(src_dir / 'Color.png', maps['color'])
    save_png_rgb(src_dir / 'NormalGL.png', maps['normal'])
    save_png_gray(src_dir / 'Roughness.png', maps['roughness'])
    save_png_gray(src_dir / 'AmbientOcclusion.png', maps['ao'])
    save_png_gray(src_dir / 'Displacement.png', maps['height'])
    return sha


def process_seamless_surface(src_id: str, size: int, prof: MaterialProfile) -> dict[str, np.ndarray]:
    raw_path = ASSETS_SRC / src_id / 'raw_color.png'
    if not raw_path.exists():
        raise FileNotFoundError(f'Missing raw master: {raw_path}')
    rgb = load_rgb(raw_path, size)
    rgb = delight_albedo(rgb, prof.delight_sigma_frac, prof.delight_strength, prof.neutral_luma)
    if not prof.skip_seamless:
        rgb = make_seamless(rgb)
    check_quality(src_id, rgb)
    return synthesize_pbr(rgb, prof)


def run_runways_and_airfields(size: int) -> None:
    print('Processing airfield textures...')
    if (ASSETS_SRC / 'nb-runway-asphalt' / 'raw_color.png').exists():
        asphalt = process_seamless_surface('nb-runway-asphalt', size, MaterialProfile(
            normal_strength=3.4, height_contrast=1.20, rough_min=0.70, rough_max=0.94, ao_strength=0.45, toksvig_gain=0.42,
        ))
        save_webp(CONTENT_TEX / 'runway-asphalt-color.webp', asphalt['color'], 'RGB', quality=92)
        lum = luma(asphalt['color'])
        basin = 1.0 - gaussian_filter(lum, sigma=size * 0.045, mode='wrap')
        b_lo, b_hi = np.percentile(basin, 5), np.percentile(basin, 95)
        puddle = np.clip((basin - b_lo) / max(float(b_hi - b_lo), 1e-4), 0.0, 1.0)
        puddle = np.clip(puddle * 0.72 + (1.0 - asphalt['height']) * 0.28, 0.0, 1.0)
        detail = np.stack([asphalt['normal'][..., 0], 1.0 - asphalt['normal'][..., 1], asphalt['roughness'], puddle], axis=-1)
        save_webp(CONTENT_TEX / 'runway-asphalt-detail.webp', detail, 'RGBA', quality=95)
    else:
        print('  [skip] nb-runway-asphalt/raw_color.png missing')

    if (ASSETS_SRC / 'nb-apron-concrete' / 'raw_color.png').exists():
        concrete = process_seamless_surface('nb-apron-concrete', size, MaterialProfile(
            normal_strength=2.6, height_contrast=1.15, rough_min=0.74, rough_max=0.95, ao_strength=0.40, toksvig_gain=0.38,
        ))
        save_webp(CONTENT_TEX / 'apron-concrete-color.webp', concrete['color'], 'RGB', quality=92)
    else:
        print('  [phase2] nb-apron-concrete/raw_color.png not yet generated; concrete keeps shader synthesis')

    strip_src = 'nb-strip-gravel' if (ASSETS_SRC / 'nb-strip-gravel' / 'raw_color.png').exists() else 'nb-gravel'
    if (ASSETS_SRC / strip_src / 'raw_color.png').exists():
        strip = process_seamless_surface(strip_src, size, MaterialProfile(
            normal_strength=3.8, height_contrast=1.22, rough_min=0.82, rough_max=0.97, ao_strength=0.55, toksvig_gain=0.48,
        ))
        save_webp(CONTENT_TEX / 'strip-gravel-color.webp', strip['color'], 'RGB', quality=92)


def run_roads(size: int) -> None:
    print('Processing road textures...')
    asphalt_src = 'nb-road-asphalt' if (ASSETS_SRC / 'nb-road-asphalt' / 'raw_color.png').exists() else 'nb-runway-asphalt'
    gravel_src = 'nb-road-gravel' if (ASSETS_SRC / 'nb-road-gravel' / 'raw_color.png').exists() else 'nb-gravel'
    for src_id, out_prefix, prof in [
        (asphalt_src, 'road-asphalt', MaterialProfile(normal_strength=3.2, height_contrast=1.18, rough_min=0.72, rough_max=0.94, ao_strength=0.45, toksvig_gain=0.42)),
        (gravel_src, 'road-gravel', MaterialProfile(normal_strength=3.8, height_contrast=1.22, rough_min=0.82, rough_max=0.97, ao_strength=0.55, toksvig_gain=0.48)),
    ]:
        if not (ASSETS_SRC / src_id / 'raw_color.png').exists():
            print(f'  [skip] {src_id}/raw_color.png missing')
            continue
        maps = process_seamless_surface(src_id, size, prof)
        save_webp(CONTENT_TEX / f'{out_prefix}-color.webp', maps['color'], 'RGB', quality=92)
        detail = np.stack([maps['normal'][..., 0], maps['normal'][..., 1], maps['roughness'], maps['height']], axis=-1)
        save_webp(CONTENT_TEX / f'{out_prefix}-detail.webp', detail, 'RGBA', quality=94)


def run_standalone_terrain(size: int) -> None:
    print('Processing standalone Keflavik fallback terrain texture...')
    if (ASSETS_SRC / 'nb-standalone-terrain' / 'raw_color.png').exists():
        maps = process_seamless_surface('nb-standalone-terrain', size, MaterialProfile(
            normal_strength=3.2, height_contrast=1.20, rough_min=0.80, rough_max=0.96, ao_strength=0.50, toksvig_gain=0.40, neutral_luma=0.74,
        ))
        save_webp(CONTENT_TEX / 'standalone-terrain-detail.webp', maps['color'], 'RGB', quality=92)
    else:
        # Phase 1 synthesis from real Nano Banana 3 Icelandic biome plates (moss-lava 45% + basalt 35% + heath 20%)
        parts = [('nb-moss-lava', 0.45, (0, 0)), ('nb-basalt', 0.35, (size // 3, size // 5)), ('nb-heath', 0.20, (size // 2, size // 2))]
        if all((ASSETS_SRC / sid / 'raw_color.png').exists() for sid, _, _ in parts):
            blend = np.zeros((size, size, 3), dtype=np.float32)
            for sid, w, shift in parts:
                rgb = load_rgb(ASSETS_SRC / sid / 'raw_color.png', size)
                rgb = make_seamless(delight_albedo(rgb, 1 / 6.0, 0.88))
                blend += np.roll(rgb, shift=shift, axis=(0, 1)) * w
            blend = delight_albedo(blend, 1 / 6.0, 0.90, neutral_luma=0.74)
            blend = make_seamless(blend)
            check_quality('standalone-terrain-phase1', blend)
            save_webp(CONTENT_TEX / 'standalone-terrain-detail.webp', blend, 'RGB', quality=92)
        else:
            print('  [skip] standalone-terrain sources missing')


def run_surface_pbr(size: int) -> None:
    print('Processing naval hull and ground armor PBR maps...')
    for src_id, out_prefix, prof in [
        ('nb-naval-hull', 'naval-hull', MaterialProfile(normal_strength=3.4, height_contrast=1.20, rough_min=0.44, rough_max=0.86, ao_strength=0.50, toksvig_gain=0.35, neutral_luma=0.55)),
        ('nb-armor', 'armor', MaterialProfile(normal_strength=3.0, height_contrast=1.18, rough_min=0.56, rough_max=0.90, ao_strength=0.48, toksvig_gain=0.35, neutral_luma=0.55)),
    ]:
        if not (ASSETS_SRC / src_id / 'raw_color.png').exists():
            print(f'  [phase2] {src_id}/raw_color.png not yet generated; keeping procedural PBR fallback')
            continue
        maps = process_seamless_surface(src_id, size, prof)
        save_webp(CONTENT_TEX / f'{out_prefix}-bump.webp', maps['height'], 'L', quality=92)
        save_webp(CONTENT_TEX / f'{out_prefix}-rough.webp', maps['roughness'], 'L', quality=92)


def extract_botanical_cutout(path: Path, quad_size: int) -> tuple[np.ndarray, np.ndarray]:
    """
    Extract crisp RGBA cutout from an isolated white-background botanical plate.
    Uses border-connected flood-fill + soft white-distance ramp + white-fringe despill
    + 6-pass RGB edge dilation into transparent pixels.
    """
    rgb = load_rgb(path, quad_size)
    # Identify near-white background connected to the outer 2px border
    bright = np.min(rgb, axis=-1) > 0.86
    sat = (np.max(rgb, axis=-1) - np.min(rgb, axis=-1)) < 0.085
    bg_cand = bright & sat
    labeled, _ = label(bg_cand)
    border_labels = set(np.unique(labeled[0, :])) | set(np.unique(labeled[-1, :])) | set(np.unique(labeled[:, 0])) | set(np.unique(labeled[:, -1]))
    border_labels.discard(0)
    bg_mask = np.isin(labeled, list(border_labels))

    # Also catch bright neutral interior sky/holes trapped inside dense branches
    bright_hole = (np.min(rgb, axis=-1) > 0.91) & ((np.max(rgb, axis=-1) - np.min(rgb, axis=-1)) < 0.06)
    bg_mask = bg_mask | bright_hole

    # Smooth alpha transition over 1.5px around cutout boundary
    fg = ~bg_mask
    fg_eroded = binary_erosion(fg, iterations=1)
    fg_dilated = binary_dilation(fg, iterations=2)
    edge_band = fg_dilated & (~fg_eroded)

    # Whiteness score for soft matting on edge pixels
    whiteness = np.clip((np.min(rgb, axis=-1) - 0.72) / 0.24, 0.0, 1.0) * np.clip(1.0 - (np.max(rgb, axis=-1) - np.min(rgb, axis=-1)) / 0.14, 0.0, 1.0)
    alpha = np.where(fg, 1.0, 0.0).astype(np.float32)
    alpha = np.where(edge_band, np.clip(1.0 - whiteness * 0.95, 0.0, 1.0), alpha)
    alpha[bg_mask & (~fg_dilated)] = 0.0
    # Slight smooth feather and crisp core
    alpha = np.clip((alpha - 0.15) / 0.70, 0.0, 1.0)

    # Decontaminate white halo on semi-transparent edge pixels: out_rgb = (rgb - (1-a)*white) / a
    safe_a = np.maximum(alpha, 0.25)[..., None]
    despill = np.clip((rgb - (1.0 - alpha[..., None]) * 0.95) / safe_a, 0.0, 1.0)
    rgb_clean = np.where((alpha > 0.02)[..., None] & (alpha < 0.98)[..., None], despill, rgb)

    # 6-pass RGB edge dilation into transparent pixels so mipmaps never bleed white/black fringes
    solid = alpha >= 0.25
    work = rgb_clean.copy()
    for _ in range(6):
        need = ~solid
        if not np.any(need):
            break
        acc = np.zeros_like(work)
        cnt = np.zeros(solid.shape, dtype=np.float32)
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                if dx == 0 and dy == 0:
                    continue
                s_mask = np.roll(solid, shift=(dy, dx), axis=(0, 1))
                s_rgb = np.roll(work, shift=(dy, dx), axis=(0, 1))
                acc += np.where(s_mask[..., None], s_rgb, 0.0)
                cnt += s_mask.astype(np.float32)
        fill = need & (cnt > 0)
        work[fill] = acc[fill] / cnt[fill, None]
        solid = solid | fill

    # Synthesize detail map (normal XY, cavity AO, SSS transmittance)
    lum = luma(work) * alpha
    gx, gy = scharr_grad(lum)
    nx, ny = -gx * 2.8, gy * 2.8
    nz = np.ones_like(nx)
    inv_len = 1.0 / np.sqrt(nx * nx + ny * ny + nz * nz)
    nrm_x = (nx * inv_len) * 0.5 + 0.5
    nrm_y = (ny * inv_len) * 0.5 + 0.5
    ao = np.clip(0.55 + lum * 0.45, 0.42, 1.0)
    sss = np.clip(0.68 * alpha, 0.0, 1.0)
    detail = np.stack([nrm_x, nrm_y, ao, sss], axis=-1)
    rgba = np.concatenate([work, alpha[..., None]], axis=-1)
    return rgba, detail


def run_flora_atlas(atlas_size: int) -> None:
    print('Processing 4K botanical flora atlas...')
    q = atlas_size // 2
    color_atlas = np.zeros((atlas_size, atlas_size, 4), dtype=np.float32)
    detail_atlas = np.zeros((atlas_size, atlas_size, 4), dtype=np.float32)

    # Quadrant mapping matches src/render/floraAtlas.ts (Three.js flipY=true -> top image row is v=1):
    #   (0,0) Top-Left     -> conifer
    #   (1,0) Top-Right    -> birch
    #   (0,1) Bottom-Left  -> flower
    #   (1,1) Bottom-Right -> basaltMoss
    placements = [
        ('nb-flora-conifer', 0, 0, True),
        ('nb-flora-birch', 0, q, True),
        ('nb-flora-flower', q, 0, True),
        ('nb-flora-basalt-moss', q, q, False),
    ]
    if not all((ASSETS_SRC / src_id / 'raw_color.png').exists() for src_id, _, _, _ in placements):
        print('  [phase2] flora cutouts not yet generated; keeping procedural flora atlas fallback')
        return
    for src_id, y0, x0, is_cutout in placements:
        raw_path = ASSETS_SRC / src_id / 'raw_color.png'
        if not raw_path.exists():
            raise FileNotFoundError(f'Missing raw master: {raw_path}')
        if is_cutout:
            rgba, det = extract_botanical_cutout(raw_path, q)
            fg_cov = float(np.mean(rgba[..., 3] > 0.5))
            print(f'  [{src_id}] foreground_coverage={fg_cov:.1%}')
        else:
            pbr = process_seamless_surface(src_id, q, MaterialProfile(
                normal_strength=3.6, height_contrast=1.22, rough_min=0.80, rough_max=0.96, ao_strength=0.58, toksvig_gain=0.45,
            ))
            rgba = np.concatenate([pbr['color'], np.ones((q, q, 1), dtype=np.float32)], axis=-1)
            det = np.stack([pbr['normal'][..., 0], pbr['normal'][..., 1], pbr['ao'], np.full((q, q), 0.08, dtype=np.float32)], axis=-1)
        color_atlas[y0:y0 + q, x0:x0 + q] = rgba
        detail_atlas[y0:y0 + q, x0:x0 + q] = det

    save_webp(CONTENT_TEX / 'flora-color.webp', color_atlas, 'RGBA', quality=92)
    save_webp(CONTENT_TEX / 'flora-detail.webp', detail_atlas, 'RGBA', quality=93)


def run_arch_atlas(atlas_size: int) -> None:
    print('Processing 4K architectural building atlas...')
    q = atlas_size // 2
    color_atlas = np.zeros((atlas_size, atlas_size, 3), dtype=np.float32)
    detail_atlas = np.zeros((atlas_size, atlas_size, 4), dtype=np.float32)

    # 2x2 architectural quadrants (neutral calibrated albedo so building paint colours tint cleanly):
    #   (0,0) Top-Left     -> corrugated steel hangar cladding
    #   (1,0) Top-Right    -> weathered NATO reinforced concrete
    #   (0,1) Bottom-Left  -> Nordic residential clapboard/stucco siding
    #   (1,1) Bottom-Right -> weathered roof deck
    quads = [
        ('nb-arch-corrugated', 0, 0, MaterialProfile(normal_strength=3.6, height_contrast=1.20, rough_min=0.42, rough_max=0.76, ao_strength=0.55, toksvig_gain=0.40, neutral_luma=0.78)),
        ('nb-arch-concrete', 0, q, MaterialProfile(normal_strength=2.8, height_contrast=1.18, rough_min=0.76, rough_max=0.94, ao_strength=0.50, toksvig_gain=0.38, neutral_luma=0.76)),
        ('nb-arch-siding', q, 0, MaterialProfile(normal_strength=2.4, height_contrast=1.12, rough_min=0.68, rough_max=0.88, ao_strength=0.45, toksvig_gain=0.35, neutral_luma=0.82)),
        ('nb-arch-roof', q, q, MaterialProfile(normal_strength=3.2, height_contrast=1.18, rough_min=0.64, rough_max=0.92, ao_strength=0.52, toksvig_gain=0.45, neutral_luma=0.74)),
    ]
    if not all((ASSETS_SRC / src_id / 'raw_color.png').exists() for src_id, _, _, _ in quads):
        print('  [phase2] arch building plates not yet generated; keeping procedural building detail')
        return
    for src_id, y0, x0, prof in quads:
        pbr = process_seamless_surface(src_id, q, prof)
        color_atlas[y0:y0 + q, x0:x0 + q] = pbr['color']
        detail_atlas[y0:y0 + q, x0:x0 + q] = np.stack([pbr['normal'][..., 0], pbr['normal'][..., 1], pbr['roughness'], pbr['ao']], axis=-1)

    save_webp(CONTENT_TEX / 'arch-atlas-color.webp', color_atlas, 'RGB', quality=92)
    save_webp(CONTENT_TEX / 'arch-atlas-detail.webp', detail_atlas, 'RGBA', quality=93)


def main() -> None:
    ap = argparse.ArgumentParser(description='Process Nano Banana raw masters into seamless PBR packs.')
    ap.add_argument('--mode', choices=['terrain', 'runway', 'roads', 'standalone', 'surface-pbr', 'flora-atlas', 'arch-atlas', 'all'], default='all')
    ap.add_argument('--size', type=int, default=2048, help='Resolution for terrain/surface tiles (default 2048)')
    ap.add_argument('--atlas-size', type=int, default=4096, help='Resolution for 2x2 flora/arch atlases (default 4096)')
    ap.add_argument('--layer', type=str, help='Single terrain layer id when --mode terrain')
    args = ap.parse_args()

    CONTENT_TEX.mkdir(parents=True, exist_ok=True)
    hashes: dict[str, str] = {}

    if args.mode in ('terrain', 'all'):
        layers = [args.layer] if args.layer else [
            k for k in TERRAIN_PROFILES.keys()
            if (ASSETS_SRC / f'nb-{k}' / 'raw_color.png').exists()
        ]
        print(f'Processing {len(layers)} available terrain layer(s) at {args.size}x{args.size}...')
        for layer in layers:
            hashes[f'nb-{layer}'] = process_terrain_layer(layer, args.size)
        hash_out = ROOT / 'assets' / 'src' / 'nb-terrain-hashes.json'
        hash_out.write_text(json.dumps(hashes, indent=2) + '\n')
        print(f'Wrote SHA-256 manifest to {hash_out.relative_to(ROOT)}')

    if args.mode in ('runway', 'all'):
        run_runways_and_airfields(args.size)
    if args.mode in ('roads', 'all'):
        run_roads(args.size)
    if args.mode in ('standalone', 'all'):
        run_standalone_terrain(args.size)
    if args.mode in ('surface-pbr', 'all'):
        run_surface_pbr(args.size)
    if args.mode in ('flora-atlas', 'all'):
        run_flora_atlas(args.atlas_size)
    if args.mode in ('arch-atlas', 'all'):
        run_arch_atlas(args.atlas_size)


if __name__ == '__main__':
    main()
