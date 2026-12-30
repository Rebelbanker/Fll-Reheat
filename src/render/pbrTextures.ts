import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RedFormat, RepeatWrapping, UnsignedByteType } from 'three';
import { getEnvRedBytes } from './textureLoader';

// Shared procedural PBR micro-detail texture maps (bump + roughness) generated deterministically in memory
// using DataTexture (zero DOM/Canvas dependency so headless Vitest suites and WebGL share identical materials).

export interface PbrSurfaceMaps {
  bumpMap: DataTexture;
  roughnessMap: DataTexture;
}

const hash2 = (x: number, y: number, seed: number): number => {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 2147483647)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

function smoothNoise(u: number, v: number, period: number, seed: number): number {
  const x = u * period;
  const y = v * period;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const at = (i: number, j: number) => hash2(((i % period) + period) % period, ((j % period) + period) % period, seed);
  const a = at(x0, y0) * (1 - sx) + at(x0 + 1, y0) * sx;
  const b = at(x0, y0 + 1) * (1 - sx) + at(x0 + 1, y0 + 1) * sx;
  return a + (b - a) * sy;
}

function fbm(u: number, v: number, basePeriod: number, octaves: number, seed: number): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += amp * smoothNoise(u, v, basePeriod << o, seed + o * 53);
    norm += amp;
    amp *= 0.52;
  }
  return sum / norm;
}

function makeGreyTex(data: Uint8Array, size: number, repeatX = 1, repeatY = 1): DataTexture {
  const tex = new DataTexture(data, size, size, RedFormat, UnsignedByteType);
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.minFilter = LinearMipmapLinearFilter;
  tex.magFilter = LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

let cachedAircraft: PbrSurfaceMaps | null = null;
let cachedNaval: PbrSurfaceMaps | null = null;
let cachedArmor: PbrSurfaceMaps | null = null;
let cachedCrinkle: PbrSurfaceMaps | null = null;
let cachedPanel: PbrSurfaceMaps | null = null;

/** Riveted & paneled military aircraft skin (crisp recessed panel seams, subtle directional metal grain & oil-streak roughness). */
export function aircraftSkinMaps(): PbrSurfaceMaps {
  if (cachedAircraft) return cachedAircraft;
  const N = 256;
  const bump = new Uint8Array(N * N);
  const rough = new Uint8Array(N * N);
  for (let y = 0; y < N; y++) {
    const v = y / N;
    for (let x = 0; x < N; x++) {
      const u = x / N;
      const idx = y * N + x;
      // 4x4 offset aluminum skin panels with recessed seams & subtle corner rivets
      const px = (x % 64);
      const py = (y % 64);
      const seamX = px === 0 || px === 63 ? 1 : px === 1 ? 0.35 : 0;
      const seamY = py === 0 || py === 63 ? 1 : py === 1 ? 0.35 : 0;
      const seam = Math.max(seamX, seamY);
      const rivet = ((px === 4 || px === 60) && (py % 16 === 4)) || ((py === 4 || py === 60) && (px % 16 === 4)) ? 0.45 : 0;
      // Subtle per-panel tone & micro oil-canning undulation
      const panelId = Math.floor(x / 64) + Math.floor(y / 64) * 7;
      const panelBias = (hash2(panelId, 3, 19) - 0.5) * 0.14;
      const brush = (smoothNoise(u * 1, v * 4, 16, 41) - 0.5) * 0.12;
      const grime = fbm(u, v, 4, 4, 73);
      const bVal = Math.max(0, Math.min(1, 0.58 - seam * 0.46 - rivet * 0.22 + brush + panelBias * 0.35));
      // Panel seams & weathered patches are slightly rougher; center of panels keeps satin aircraft sheen
      const rVal = Math.max(0.55, Math.min(1, 0.78 + seam * 0.18 + (grime - 0.5) * 0.22 + panelBias));
      bump[idx] = Math.round(bVal * 255);
      rough[idx] = Math.round(rVal * 255);
    }
  }
  cachedAircraft = {
    bumpMap: makeGreyTex(bump, N, 3, 3),
    roughnessMap: makeGreyTex(rough, N, 3, 3),
  };
  return cachedAircraft;
}

/** Painted Cold War naval steel hull & non-skid weather deck (welded steel plates, subtle salt spray streaks). */
export function navalHullMaps(): PbrSurfaceMaps {
  if (cachedNaval) return cachedNaval;
  const N = 256;
  const bump = new Uint8Array(N * N);
  const rough = new Uint8Array(N * N);
  for (let y = 0; y < N; y++) {
    const v = y / N;
    for (let x = 0; x < N; x++) {
      const u = x / N;
      const idx = y * N + x;
      const weldH = y % 32 === 0 ? 0.55 : 0;
      const weldV = (x + Math.floor(y / 32) * 24) % 64 === 0 ? 0.42 : 0;
      const streak = fbm(u * 2.5, v * 0.5, 8, 3, 109);
      const pit = fbm(u, v, 8, 4, 211);
      const bVal = Math.max(0, Math.min(1, 0.52 + Math.max(weldH, weldV) * 0.26 + (pit - 0.5) * 0.28));
      const rVal = Math.max(0.52, Math.min(1, 0.76 + (streak - 0.5) * 0.32 + (pit - 0.5) * 0.18));
      bump[idx] = Math.round(bVal * 255);
      rough[idx] = Math.round(rVal * 255);
    }
  }
  cachedNaval = {
    bumpMap: makeGreyTex(bump, N, 4, 2),
    roughnessMap: makeGreyTex(rough, N, 4, 2),
  };
  return cachedNaval;
}

/** Rolled steel armor & matte military vehicle weathering (cast-steel micro-grain + field dust variation). */
export function armorMaps(): PbrSurfaceMaps {
  if (cachedArmor) return cachedArmor;
  const N = 128;
  const bump = new Uint8Array(N * N);
  const rough = new Uint8Array(N * N);
  for (let y = 0; y < N; y++) {
    const v = y / N;
    for (let x = 0; x < N; x++) {
      const u = x / N;
      const idx = y * N + x;
      const grain = fbm(u, v, 8, 4, 313);
      const wear = fbm(u, v, 4, 3, 419);
      bump[idx] = Math.round(Math.max(0, Math.min(1, 0.5 + (grain - 0.5) * 0.55)) * 255);
      rough[idx] = Math.round(Math.max(0.62, Math.min(1, 0.84 + (wear - 0.5) * 0.26)) * 255);
    }
  }
  cachedArmor = {
    bumpMap: makeGreyTex(bump, N, 2, 2),
    roughnessMap: makeGreyTex(rough, N, 2, 2),
  };
  return cachedArmor;
}

/**
 * Upgrade cached non-aircraft PBR DataTextures (`navalHullMaps`, `armorMaps`) in-place from preloaded
 * 2K Nano Banana WebPs before Frame 0 upload. Leaves aircraft & cockpit maps untouched.
 */
export function upgradePbrSurfaceTextures(maxAnisotropy = 8): void {
  const apply = (maps: PbrSurfaceMaps, bumpId: 'naval-hull-bump' | 'armor-bump', roughId: 'naval-hull-rough' | 'armor-rough') => {
    const b = getEnvRedBytes(bumpId);
    const r = getEnvRedBytes(roughId);
    if (b) {
      maps.bumpMap.image = { data: b.data, width: b.width, height: b.height };
      maps.bumpMap.anisotropy = Math.min(8, maxAnisotropy);
      maps.bumpMap.needsUpdate = true;
    }
    if (r) {
      maps.roughnessMap.image = { data: r.data, width: r.width, height: r.height };
      maps.roughnessMap.anisotropy = Math.min(8, maxAnisotropy);
      maps.roughnessMap.needsUpdate = true;
    }
  };
  apply(navalHullMaps(), 'naval-hull-bump', 'naval-hull-rough');
  apply(armorMaps(), 'armor-bump', 'armor-rough');
}

/** Cold War cockpit crinkle-coat matte black enamel for glareshield coamings and instrument bezels. */
export function cockpitCrinkleMaps(): PbrSurfaceMaps {
  if (cachedCrinkle) return cachedCrinkle;
  const N = 256;
  const bump = new Uint8Array(N * N);
  const rough = new Uint8Array(N * N);
  for (let y = 0; y < N; y++) {
    const v = y / N;
    for (let x = 0; x < N; x++) {
      const u = x / N;
      const idx = y * N + x;
      const fine = hash2(x, y, 521);
      const med = smoothNoise(u, v, 32, 617);
      const crinkle = fine * 0.55 + med * 0.45;
      bump[idx] = Math.round(Math.max(0, Math.min(1, 0.25 + crinkle * 0.72)) * 255);
      rough[idx] = Math.round(Math.max(0.75, Math.min(1, 0.86 + (crinkle - 0.5) * 0.22)) * 255);
    }
  }
  cachedCrinkle = {
    bumpMap: makeGreyTex(bump, N, 6, 6),
    roughnessMap: makeGreyTex(rough, N, 6, 6),
  };
  return cachedCrinkle;
}

/** Brushed satin-painted RAF/USN cockpit enamel with subtle hand-wear sheen variation for sills and canopy arches. */
export function cockpitPanelMaps(): PbrSurfaceMaps {
  if (cachedPanel) return cachedPanel;
  const N = 256;
  const bump = new Uint8Array(N * N);
  const rough = new Uint8Array(N * N);
  for (let y = 0; y < N; y++) {
    const v = y / N;
    for (let x = 0; x < N; x++) {
      const u = x / N;
      const idx = y * N + x;
      const brush = smoothNoise(u * 2, v * 0.5, 16, 733);
      const wear = fbm(u, v, 4, 3, 827);
      bump[idx] = Math.round(Math.max(0, Math.min(1, 0.44 + brush * 0.24 + (wear - 0.5) * 0.14)) * 255);
      rough[idx] = Math.round(Math.max(0.60, Math.min(1, 0.80 + (wear - 0.5) * 0.28)) * 255);
    }
  }
  cachedPanel = {
    bumpMap: makeGreyTex(bump, N, 4, 4),
    roughnessMap: makeGreyTex(rough, N, 4, 4),
  };
  return cachedPanel;
}
