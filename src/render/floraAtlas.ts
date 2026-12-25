import {
  CanvasTexture,
  ClampToEdgeWrapping,
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  RGBAFormat,
  SRGBColorSpace,
  Texture,
  UnsignedByteType,
} from 'three';
import { getEnvTexture } from './textureLoader';

// Procedural PBR botanical atlas generated once at startup (zero external assets, single-file bundle safe).
// Layout (Three.js UV with flipY = true):
//   (0,0) Top-Left     u:[0.02..0.48], v:[0.52..0.98] -> Sitka spruce / pine / larch conifer needle frond spray
//   (1,0) Top-Right    u:[0.52..0.98], v:[0.52..0.98] -> Downy / dwarf birch serrated leaf sprig
//   (0,1) Bottom-Left  u:[0.02..0.48], v:[0.02..0.48] -> Arctic lupine, crowberry heather & flowering sedge
//   (1,1) Bottom-Right u:[0.52..0.98], v:[0.02..0.48] -> Volcanic basalt & wooly fringe moss ("hraun") surface detail

export const ATLAS_UV = {
  conifer: { u0: 0.02, v0: 0.52, u1: 0.48, v1: 0.98 },
  birch: { u0: 0.52, v0: 0.52, u1: 0.98, v1: 0.98 },
  flower: { u0: 0.02, v0: 0.02, u1: 0.48, v1: 0.48 },
  basaltMoss: { u0: 0.52, v0: 0.02, u1: 0.98, v1: 0.48 },
} as const;

export interface FloraAtlas {
  /** sRGB albedo with crisp botanical alpha cutout and RGB edge bleed (prevents black fringes on mipmaps). */
  colorTex: Texture;
  /** Tangent-space normal map (RG) + baked botanical cavity/AO (B) + translucency mask (A). */
  detailTex: Texture;
}

let cachedAtlas: FloraAtlas | null = null;

function hash(n: number): number {
  let h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function makeFallbackAtlas(): FloraAtlas {
  const c = new Uint8Array([140, 165, 115, 255, 140, 165, 115, 255, 140, 165, 115, 255, 140, 165, 115, 255]);
  const d = new Uint8Array([128, 128, 220, 128, 128, 128, 220, 128, 128, 128, 220, 128, 128, 128, 220, 128]);
  const colorTex = new DataTexture(c, 2, 2, RGBAFormat, UnsignedByteType);
  colorTex.colorSpace = SRGBColorSpace;
  colorTex.needsUpdate = true;
  const detailTex = new DataTexture(d, 2, 2, RGBAFormat, UnsignedByteType);
  detailTex.needsUpdate = true;
  return { colorTex, detailTex };
}

/** Paint Quadrant (0,0): dense layered sub-arctic Sitka spruce / conifer needle boughs onto [0..half, 0..half]. */
function drawConiferQuadrant(ctx: CanvasRenderingContext2D, half: number): void {
  const cx = half * 0.5;
  const baseY = half * 0.95;

  ctx.lineCap = 'round';
  const branches: Array<[number, number, number]> = [
    [-0.96, 0.72, 3.4],
    [0.96, 0.72, 3.4],
    [-0.72, 0.82, 4.0],
    [0.72, 0.82, 4.0],
    [-0.48, 0.88, 4.6],
    [0.48, 0.88, 4.6],
    [-0.24, 0.93, 5.2],
    [0.24, 0.93, 5.2],
    [0.0, 0.95, 6.4],
  ];

  // Pass 1: Dense shaded interior needle underlayer so mipmaps stay lush from 200-800 m
  for (let b = 0; b < branches.length; b++) {
    const [ang, lenScale] = branches[b]!;
    const dx = Math.sin(ang);
    const dy = -Math.cos(ang);
    const len = half * 0.84 * lenScale;
    const steps = 48;
    for (let s = 1; s < steps; s++) {
      const t = s / steps;
      const bx = cx + dx * len * t;
      const by = baseY + dy * len * t;
      const taper = (1 - t * 0.48) * (0.76 + 0.24 * Math.sin(t * Math.PI));
      const nx = -dy;
      const ny = dx;
      for (const side of [-1, 1]) {
        const needleLen = half * 0.20 * taper * (0.80 + 0.35 * hash(b * 701 + s * 17 + (side > 0 ? 1 : 0)));
        const fwd = 0.52 + 0.36 * hash(b * 211 + s * 23);
        const ex = bx + (nx * side * 0.90 + dx * fwd) * needleLen;
        const ey = by + (ny * side * 0.90 + dy * fwd) * needleLen;
        const shade = Math.round(148 + 46 * t);
        ctx.strokeStyle = `rgba(${shade}, ${Math.min(255, Math.round(shade * 1.06))}, ${Math.round(shade * 0.92)}, 0.97)`;
        ctx.lineWidth = 4.8 + 2.2 * (1 - t * 0.3);
        ctx.beginPath();
        ctx.moveTo(bx, by);
        ctx.lineTo(ex, ey);
        ctx.stroke();
      }
    }
  }

  // Pass 2: Twig stems & crisp outer sunlit needle shoots
  for (let b = 0; b < branches.length; b++) {
    const [ang, lenScale, thick] = branches[b]!;
    const dx = Math.sin(ang);
    const dy = -Math.cos(ang);
    const len = half * 0.82 * lenScale;

    ctx.strokeStyle = 'rgba(136, 122, 106, 0.98)';
    ctx.lineWidth = thick;
    ctx.beginPath();
    ctx.moveTo(cx, baseY);
    ctx.lineTo(cx + dx * len * 0.92, baseY + dy * len * 0.92);
    ctx.stroke();

    const steps = 50;
    for (let s = 2; s < steps; s++) {
      const t = s / steps;
      const bx = cx + dx * len * t;
      const by = baseY + dy * len * t;
      const taper = (1 - t * 0.54) * (0.72 + 0.28 * Math.sin(t * Math.PI));
      const nx = -dy;
      const ny = dx;

      for (const side of [-1, 1]) {
        const needleLen = half * 0.175 * taper * (0.78 + 0.40 * hash(b * 997 + s * 13 + (side > 0 ? 1 : 0)));
        const fwd = 0.60 + 0.35 * hash(b * 313 + s * 29);
        const ex = bx + (nx * side * 0.88 + dx * fwd) * needleLen;
        const ey = by + (ny * side * 0.88 + dy * fwd) * needleLen;
        const shade = Math.min(255, Math.round(188 + 62 * t + 18 * (hash(s * 71 + b) - 0.5)));
        const gBoost = Math.min(255, Math.round(shade * 1.05));
        ctx.strokeStyle = `rgba(${shade}, ${gBoost}, ${Math.round(shade * 0.94)}, 0.99)`;
        ctx.lineWidth = 3.2 + 1.6 * (1 - t * 0.4);
        ctx.beginPath();
        ctx.moveTo(bx, by);
        ctx.lineTo(ex, ey);
        ctx.stroke();
      }
    }
  }
}

/** Paint Quadrant (1,0): lush downy birch / dwarf birch serrated leaf cluster onto [half..size, 0..half]. */
function drawBirchQuadrant(ctx: CanvasRenderingContext2D, half: number): void {
  const ox = half;
  const cx = ox + half * 0.5;
  const baseY = half * 0.95;

  const twigs: Array<[number, number, number]> = [
    [-0.64, 0.78, 0.22],
    [0.64, 0.78, 0.22],
    [-0.44, 0.86, 0.38],
    [0.44, 0.86, 0.38],
    [-0.22, 0.92, 0.58],
    [0.22, 0.92, 0.58],
    [0.0, 0.95, 0.0],
  ];

  ctx.lineCap = 'round';
  ctx.strokeStyle = 'rgba(164, 154, 140, 0.96)';
  ctx.lineWidth = 4.5;
  ctx.beginPath();
  ctx.moveTo(cx, baseY);
  ctx.lineTo(cx, baseY - half * 0.84);
  ctx.stroke();

  for (let tIdx = 0; tIdx < twigs.length; tIdx++) {
    const [ang, lenScale, startT] = twigs[tIdx]!;
    const sx = cx;
    const sy = baseY - half * 0.78 * startT;
    const ex = sx + Math.sin(ang) * half * 0.48 * lenScale;
    const ey = sy - Math.cos(ang) * half * 0.58 * lenScale;

    ctx.strokeStyle = 'rgba(160, 150, 138, 0.95)';
    ctx.lineWidth = 2.8;
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(ex, ey);
    ctx.stroke();

    const leaves = 18;
    for (let k = 0; k < leaves; k++) {
      const f = (k + 0.4) / leaves;
      const lx = sx + (ex - sx) * f;
      const ly = sy + (ey - sy) * f;
      for (const side of [-1, 1]) {
        if (hash(tIdx * 101 + k * 19 + (side > 0 ? 3 : 7)) < 0.08) continue;
        const leafAng = ang + side * (0.62 + 0.42 * hash(k * 43 + tIdx)) + (hash(k * 73) - 0.5) * 0.3;
        const r = half * (0.056 + 0.032 * (1 - f * 0.35)) * (0.82 + 0.36 * hash(tIdx * 67 + k * 11));
        const shade = Math.round(138 + 102 * (f * 0.65 + 0.35 * hash(tIdx * 37 + k)) + (hash(k * 31 + side) - 0.5) * 24);
        ctx.save();
        ctx.translate(lx + Math.sin(leafAng) * r * 0.78, ly - Math.cos(leafAng) * r * 0.78);
        ctx.rotate(leafAng);
        ctx.fillStyle = `rgba(${Math.round(shade * 0.94)}, ${Math.min(255, shade)}, ${Math.round(shade * 0.84)}, 0.99)`;
        ctx.beginPath();
        ctx.moveTo(0, -r * 1.15);
        ctx.quadraticCurveTo(r * 0.95, -r * 0.2, r * 0.58, r * 0.65);
        ctx.quadraticCurveTo(0, r * 0.95, -r * 0.58, r * 0.65);
        ctx.quadraticCurveTo(-r * 0.95, -r * 0.2, 0, -r * 1.15);
        ctx.fill();
        ctx.restore();
      }
    }
  }
}

/** Paint Quadrant (0,1): Arctic lupine spires, crowberry blooms & basal sedge blades onto [0..half, half..size]. */
function drawFlowerQuadrant(ctx: CanvasRenderingContext2D, half: number): void {
  const baseY = half * 1.96;

  // 1. Basal bright-green sedge blades fanning out
  ctx.lineCap = 'round';
  for (let i = 0; i < 22; i++) {
    const u = 0.14 + 0.72 * (i / 21);
    const sx = half * (u + (hash(i * 19) - 0.5) * 0.04);
    const tipX = sx + (u - 0.5) * half * 0.46;
    const tipY = baseY - half * (0.34 + 0.34 * hash(i * 41));
    const ctrlX = (sx + tipX) * 0.5;
    const ctrlY = baseY - (baseY - tipY) * 0.68;
    const g = Math.round(138 + 48 * hash(i * 73));
    ctx.strokeStyle = `rgba(${Math.round(g * 0.66)}, ${g}, ${Math.round(g * 0.44)}, 0.99)`;
    ctx.lineWidth = 4.2;
    ctx.beginPath();
    ctx.moveTo(sx, baseY);
    ctx.quadraticCurveTo(ctrlX, ctrlY, tipX, tipY);
    ctx.stroke();
  }

  // 2. Five tall Icelandic Arctic lupine racemes (deep violet-blue with pale lilac tips) & crowberry blossoms
  const spikes: Array<[number, number, number]> = [
    [0.24, 0.72, 0.9],
    [0.39, 0.86, 1.05],
    [0.52, 0.90, 1.1],
    [0.65, 0.82, 0.95],
    [0.77, 0.68, 0.85],
  ];
  for (let s = 0; s < spikes.length; s++) {
    const [u, hFrac, sc] = spikes[s]!;
    const sx = half * u;
    const sy = baseY;
    const tx = sx + (u - 0.5) * half * 0.12;
    const ty = baseY - half * hFrac;

    // Flower stalk
    ctx.strokeStyle = 'rgba(104, 138, 72, 0.98)';
    ctx.lineWidth = 3.8;
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(tx, ty);
    ctx.stroke();

    // Tightly packed lupine blossom whorls on upper 55% of stalk
    const blossoms = 20;
    for (let b = 0; b < blossoms; b++) {
      const f = b / (blossoms - 1);
      const posAlong = 0.42 + f * 0.58;
      const bx = sx + (tx - sx) * posAlong + (hash(s * 83 + b) - 0.5) * 14 * sc * (1 - f * 0.55);
      const by = sy + (ty - sy) * posAlong;
      const r = (9.5 - f * 5.2) * sc;
      // Rich violet-indigo base fading to pale lilac-white apex
      const red = Math.round(122 + f * 78);
      const grn = Math.round(92 + f * 74);
      const blu = Math.round(196 + f * 48);
      ctx.fillStyle = `rgba(${red}, ${grn}, ${blu}, 0.99)`;
      ctx.beginPath();
      ctx.ellipse(bx, by, r * 1.1, r * 0.82, (hash(b * 29 + s) - 0.5) * 0.8, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

/** Paint Quadrant (1,1): tileable volcanic basalt & moss surface micro-detail onto [half..size, half..size]. */
function drawBasaltMossQuadrant(ctx: CanvasRenderingContext2D, half: number): void {
  const ox = half;
  const oy = half;
  const img = ctx.createImageData(half, half);
  const data = img.data;
  const cell = 32;
  const valNoise = (u: number, v: number, period: number, seed: number): number => {
    const x = u * period;
    const y = v * period;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = x - x0;
    const fy = y - y0;
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const at = (ix: number, iy: number) => hash(((ix % period) * 73856093) ^ ((iy % period) * 19349663) ^ seed);
    return (at(x0, y0) * (1 - sx) + at(x0 + 1, y0) * sx) * (1 - sy) + (at(x0, y0 + 1) * (1 - sx) + at(x0 + 1, y0 + 1) * sx) * sy;
  };
  for (let y = 0; y < half; y++) {
    const v = y / half;
    for (let x = 0; x < half; x++) {
      const u = x / half;
      const n1 = valNoise(u, v, cell >> 2, 11);
      const n2 = valNoise(u, v, cell >> 1, 29);
      const n3 = valNoise(u, v, cell, 47);
      const n4 = valNoise(u, v, cell << 1, 71);
      const val = n1 * 0.42 + n2 * 0.28 + n3 * 0.18 + n4 * 0.12;
      const lum = 0.72 + (val - 0.5) * 0.56;
      const k = (y * half + x) * 4;
      data[k] = Math.round(Math.min(255, Math.max(45, lum * 228)));
      data[k + 1] = Math.round(Math.min(255, Math.max(45, lum * 234)));
      data[k + 2] = Math.round(Math.min(255, Math.max(45, lum * 220)));
      data[k + 3] = 255;
    }
  }
  ctx.putImageData(img, ox, oy);
}

/**
 * Dilate opaque RGB into adjacent transparent texels so bilinear filtering & mipmaps
 * never pull black fringes around crisp leaves/flowers.
 */
function bleedTransparentRgb(data: Uint8ClampedArray, size: number): void {
  const copy = new Uint8ClampedArray(data);
  for (let pass = 0; pass < 3; pass++) {
    const src = pass === 0 ? copy : new Uint8ClampedArray(data);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const idx = (y * size + x) * 4;
        if (src[idx + 3]! >= 24) continue;
        let r = 0;
        let g = 0;
        let b = 0;
        let cnt = 0;
        for (let oy = -1; oy <= 1; oy++) {
          const yy = Math.min(size - 1, Math.max(0, y + oy));
          for (let ox = -1; ox <= 1; ox++) {
            const xx = Math.min(size - 1, Math.max(0, x + ox));
            const n = (yy * size + xx) * 4;
            if (src[n + 3]! >= 24) {
              r += src[n]!;
              g += src[n + 1]!;
              b += src[n + 2]!;
              cnt++;
            }
          }
        }
        if (cnt > 0) {
          data[idx] = Math.round(r / cnt);
          data[idx + 1] = Math.round(g / cnt);
          data[idx + 2] = Math.round(b / cnt);
        }
      }
    }
  }
}

/** Build shared cached procedural botanical atlas (1024x1024). */
export function getFloraAtlas(): FloraAtlas {
  const preColor = getEnvTexture('flora-color');
  const preDetail = getEnvTexture('flora-detail');
  if (preColor && preDetail) {
    cachedAtlas = { colorTex: preColor, detailTex: preDetail };
    return cachedAtlas;
  }
  if (cachedAtlas) return cachedAtlas;
  if (typeof document === 'undefined') {
    cachedAtlas = makeFallbackAtlas();
    return cachedAtlas;
  }

  const size = 1024;
  const half = size / 2;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  drawConiferQuadrant(ctx, half);
  drawBirchQuadrant(ctx, half);
  drawFlowerQuadrant(ctx, half);
  drawBasaltMossQuadrant(ctx, half);

  const img = ctx.getImageData(0, 0, size, size);
  const src = img.data;

  // Build matching tangent-space normal + cavity AO + SSS detail map before RGB edge bleeding
  const detailBytes = new Uint8Array(size * size * 4);
  const lumAt = (x: number, y: number): number => {
    const cx = Math.min(size - 1, Math.max(0, x));
    const cy = Math.min(size - 1, Math.max(0, y));
    const k = (cy * size + cx) * 4;
    const a = src[k + 3]! / 255;
    const l = (src[k]! * 0.299 + src[k + 1]! * 0.587 + src[k + 2]! * 0.114) / 255;
    return l * a;
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const gx = (lumAt(x + 1, y) - lumAt(x - 1, y)) * 2.8;
      const gy = (lumAt(x, y + 1) - lumAt(x, y - 1)) * 2.8;
      const inv = 1 / Math.hypot(gx, gy, 1);
      const k = (y * size + x) * 4;
      const alpha = src[k + 3]! / 255;
      const l = lumAt(x, y);
      detailBytes[k] = Math.round((-gx * inv * 0.5 + 0.5) * 255);
      detailBytes[k + 1] = Math.round((-gy * inv * 0.5 + 0.5) * 255);
      // Cavity AO in B: slightly darker on dense overlap/bark, bright on outer tips
      detailBytes[k + 2] = Math.round(Math.min(1, Math.max(0.45, 0.58 + l * 0.42)) * 255);
      // Backlit SSS transmittance in A: higher on foliage quadrants, lower on opaque basalt/moss quadrant
      const isBasaltQuad = x >= half && y >= half;
      detailBytes[k + 3] = Math.round((isBasaltQuad ? 0.08 : 0.65 * alpha) * 255);
    }
  }

  bleedTransparentRgb(src, size);
  ctx.putImageData(img, 0, 0);

  const colorTex = new CanvasTexture(canvas);
  colorTex.colorSpace = SRGBColorSpace;
  colorTex.wrapS = ClampToEdgeWrapping;
  colorTex.wrapT = ClampToEdgeWrapping;
  colorTex.minFilter = LinearMipmapLinearFilter;
  colorTex.magFilter = LinearFilter;
  colorTex.generateMipmaps = true;
  colorTex.anisotropy = 4;
  colorTex.needsUpdate = true;

  const detailTex = new DataTexture(detailBytes, size, size, RGBAFormat, UnsignedByteType);
  detailTex.wrapS = ClampToEdgeWrapping;
  detailTex.wrapT = ClampToEdgeWrapping;
  detailTex.minFilter = LinearMipmapLinearFilter;
  detailTex.magFilter = LinearFilter;
  detailTex.generateMipmaps = true;
  detailTex.anisotropy = 4;
  detailTex.needsUpdate = true;

  cachedAtlas = { colorTex, detailTex };
  return cachedAtlas;
}
