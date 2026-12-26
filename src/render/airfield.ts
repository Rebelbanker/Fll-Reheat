import {
  BoxGeometry, BufferAttribute, BufferGeometry, CanvasTexture, CylinderGeometry, DataTexture, DoubleSide, Group, LinearFilter,
  LinearMipmapLinearFilter, Mesh, RGBAFormat, RepeatWrapping, SRGBColorSpace, Texture, UnsignedByteType,
} from 'three';
import { MeshPhysicalNodeMaterial, MeshStandardNodeMaterial, type WebGPURenderer } from 'three/webgpu';
import {
  attribute, cameraPosition, clamp, dot, float, Fn, mix, normalWorldGeometry, normalize, positionLocal, positionWorld, pow, smoothstep, sqrt, texture,
  transformNormalToView, uv, vec2, vec3, vec4,
} from 'three/tsl';
import { runwayFrame, runwayPlaneHeight, type RunwayFrame, type RunwaySpec, type RunwaySurface, type World } from '../sim';
import type { WorldGrid } from '../world/grid';
import { meshHeightAt } from '../world/tileMesh';
import { fbm } from './noise';
import { LIGHT_COLOURS, buildApproachStrobeSprites, buildRunwayLightSprites } from './runwayLights';
import { getEnvImage, getEnvTexture } from './textureLoader';
import { applyPlanetCurvatureLocalNode, planetCurvatureDropNode } from './tsl/atmosphereNodes';
import { climateTslUniforms } from './tsl/climateNodes';
import { stochasticTileNode, type TslVal } from './tsl/noiseNodes';
import { wetGroundReflection } from './wetReflection';
import { wxGroundSunVisNode, wxTslUniforms } from './tsl/weatherNodes';
import type { WeatherUniforms } from './weatherUniforms';

// PBR runway surfaces with weathered asphalt/concrete markings, yellow blast-pad chevrons, streaked touchdown rubber,
// tiled micro-normal aggregate detail, live rain puddles (driven by weather uWxLight.w), PAPI glideslope & edge lights.

const PX_PER_M_ALONG = 1.25;
const PX_PER_M_ACROSS = 2.6;

/** Whether a runway has lights: hard runways do unless the file says otherwise, gravel and grass strips do not unless it says so. */
export function runwayIsLit(spec: RunwaySpec): boolean {
  return spec.lit ?? (spec.surface ?? 'asphalt') === 'asphalt';
}

/**
 * Shared cached 256x256 seamless procedural asphalt/concrete micro-detail texture reused across every airfield:
 *   R, G: slope of the aggregate bumps and of rare hairline tar cracks (128 = flat). Real rain grooves are 4 cm apart, far too fine to draw:
 *         drawn wider they turned the whole runway into stripes under a low sun.
 *   B:    micro roughness variation (0.55..0.95).
 *   A:    organic low-spot puddle depression mask (0..1) for wet-weather mirror reflections.
 */
let cachedRunwayDetail: Texture | null = null;
export function runwayDetailTexture(): Texture {
  const preloaded = getEnvTexture('runway-asphalt-detail');
  if (preloaded) return preloaded;
  if (cachedRunwayDetail) return cachedRunwayDetail;
  const size = 256;
  const h = new Float32Array(size * size);
  const puddle = new Float32Array(size * size);
  const hash = (x: number, y: number, seed: number): number => {
    let v = (x * 374761393 + y * 668265263 + seed * 2147483647) | 0;
    v = Math.imul(v ^ (v >>> 13), 1274126177);
    return ((v ^ (v >>> 16)) >>> 0) / 4294967296;
  };
  const val = (u: number, v: number, period: number, seed: number): number => {
    const x = u * period;
    const y = v * period;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = x - x0;
    const fy = y - y0;
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const at = (i: number, j: number) => hash(((i % period) + period) % period, ((j % period) + period) % period, seed);
    return (at(x0, y0) * (1 - sx) + at(x0 + 1, y0) * sx) * (1 - sy) + (at(x0, y0 + 1) * (1 - sx) + at(x0 + 1, y0 + 1) * sx) * sy;
  };
  for (let j = 0; j < size; j++) {
    const v = j / size;
    for (let i = 0; i < size; i++) {
      const u = i / size;
      const coarse = val(u, v, 6, 41) * 0.45 + val(u, v, 12, 42) * 0.30;
      const grain = val(u, v, 32, 43) * 0.17 + val(u, v, 64, 44) * 0.08;
      // Occasional hairline tar crack
      const ridge = 1 - Math.abs(2 * val(u, v, 8, 57) - 1);
      const broken = val(u, v, 4, 58) > 0.6; // cracked in places, not everywhere
      const crack = broken && ridge > 0.95 ? -(ridge - 0.95) * 0.9 : 0;
      h[j * size + i] = coarse + grain + crack;
      puddle[j * size + i] = 1 - (val(u, v, 3, 71) * 0.65 + val(u, v, 6, 72) * 0.35);
    }
  }
  const data = new Uint8Array(size * size * 4);
  const strength = 4.2;
  for (let j = 0; j < size; j++) {
    const jm = (j - 1 + size) % size;
    const jp = (j + 1) % size;
    for (let i = 0; i < size; i++) {
      const im = (i - 1 + size) % size;
      const ip = (i + 1) % size;
      const gx = (h[j * size + ip]! - h[j * size + im]!) * strength;
      const gz = (h[jp * size + i]! - h[jm * size + i]!) * strength;
      const inv = 1 / Math.hypot(gx, gz, 1);
      const rough = Math.min(0.96, Math.max(0.55, 0.78 + (h[j * size + i]! - 0.5) * 0.32));
      const k = (j * size + i) * 4;
      data[k] = Math.round(Math.min(Math.max(-gx * inv * 0.5 + 0.5, 0), 1) * 255);
      data[k + 1] = Math.round(Math.min(Math.max(-gz * inv * 0.5 + 0.5, 0), 1) * 255);
      data[k + 2] = Math.round(rough * 255);
      data[k + 3] = Math.round(Math.min(Math.max(puddle[j * size + i]!, 0), 1) * 255);
    }
  }
  const tex = new DataTexture(data, size, size, RGBAFormat, UnsignedByteType);
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.magFilter = LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  cachedRunwayDetail = tex;
  return tex;
}

/** The look of a gravel or grass strip: no paint, a worn or mown strip in the middle, and white markers along the edges and across the ends. */
function looseTexture(spec: RunwaySpec, lengthM: number, maxAniso: number, kind: Exclude<RunwaySurface, 'asphalt'>): CanvasTexture {
  const w = Math.min(Math.round(lengthM * 0.9), 2048);
  const h = Math.max(16, Math.round(spec.widthM * 1.8));
  const sx = w / lengthM;
  const sy = h / spec.widthM;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  const gravelImg = kind === 'gravel' ? getEnvImage('strip-gravel-color') : null;
  if (gravelImg) {
    const tileW = Math.max(24, Math.round(16 * sx));
    const tileH = Math.max(24, Math.round(16 * sy));
    const cols = Math.ceil(w / tileW) + 1;
    const rows = Math.ceil(h / tileH) + 1;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const rot = ((c * 73 + r * 37) & 3) * (Math.PI / 2);
        ctx.save();
        ctx.translate((c + 0.5) * tileW, (r + 0.5) * tileH);
        ctx.rotate(rot);
        ctx.drawImage(gravelImg, -tileW * 0.55, -tileH * 0.55, tileW * 1.1, tileH * 1.1);
        ctx.restore();
      }
    }
    // Darken edges slightly and lighten centre wheel track wear
    const wearGrad = ctx.createLinearGradient(0, 0, 0, h);
    wearGrad.addColorStop(0, 'rgba(18,16,14,0.22)');
    wearGrad.addColorStop(0.5, 'rgba(215,205,190,0.10)');
    wearGrad.addColorStop(1, 'rgba(18,16,14,0.22)');
    ctx.fillStyle = wearGrad;
    ctx.fillRect(0, 0, w, h);
  } else {
    const img = ctx.createImageData(w, h);
    const seed = kind === 'gravel' ? 21 : 33;
    for (let j = 0; j < h; j++) {
      const across = Math.abs((j + 0.5) / h - 0.5) * 2;
      for (let i = 0; i < w; i++) {
        const n = fbm(i / 40, j / 9, 3, seed);
        const speck = fbm(i / 2.5, j / 2.5, 2, seed + 7);
        const wear = 1 - across * across;
        const k = (j * w + i) * 4;
        if (kind === 'gravel') {
          const v = 92 + n * 22 + speck * 16 + wear * 14;
          img.data[k] = v + 6;
          img.data[k + 1] = v;
          img.data[k + 2] = v - 10;
        } else {
          const v = n * 22 + speck * 14;
          img.data[k] = 82 + v + wear * 14;
          img.data[k + 1] = 104 + v + wear * 12;
          img.data[k + 2] = 58 + v * 0.6 + wear * 4;
        }
        img.data[k + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }
  ctx.fillStyle = kind === 'gravel' ? 'rgba(60,56,50,0.22)' : 'rgba(70,84,44,0.25)';
  for (const side of [-1, 1]) ctx.fillRect(0, h / 2 + side * 3.2 * sy - 0.9 * sy, w, 1.8 * sy);
  ctx.fillStyle = 'rgba(236,236,228,0.92)';
  for (let a = 0; a <= lengthM; a += 60) for (const side of [0, 1]) ctx.fillRect(a * sx - 0.6 * sx, side === 0 ? 0 : h - 1.3 * sy, 1.2 * sx, 1.3 * sy);
  for (const e of [0, 1]) for (let c = -spec.widthM / 2; c <= spec.widthM / 2; c += 3) ctx.fillRect(e === 0 ? 2.5 * sx : w - 4.5 * sx, h / 2 + c * sy - 0.4 * sy, 2 * sx, 0.8 * sy);
  const t = new CanvasTexture(canvas);
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = maxAniso;
  t.generateMipmaps = true;
  t.minFilter = LinearMipmapLinearFilter;
  return t;
}

const SURFACE_LIFT_M = 0.24;
const SURFACE_OVER_M = 60;
const RUNWAY_STEP_M = 16;
const RUNWAY_SKIRT_W_M = 2.4;
const RUNWAY_SKIRT_DROP_M = 0.75;

/**
 * Exact terrain-conforming runway height at world point `(x, y)` (metres east, north):
 * takes the highest of the Level-0 triangulated terrain mesh, the smooth levelled ground height (which blends crossing runways),
 * and the ideal runway plane, plus `lift` so terrain triangles can NEVER poke through or swallow the runway during rotation.
 */
export function runwaySurfaceHeight(
  rw: RunwayFrame,
  along: number,
  x: number,
  y: number,
  world: World,
  grid?: WorldGrid | null,
  lift = SURFACE_LIFT_M,
): number {
  const gh = world.groundHeight(x, y);
  const mh = grid ? meshHeightAt(grid, (px, py) => world.groundHeight(px, py), x, y) : gh;
  const rz = runwayPlaneHeight(rw, along);
  return Math.max(mh, gh, rz) + lift;
}

/** Longitudinal stations along a runway spaced at most `RUNWAY_STEP_M` apart, preserving exact threshold & overrun stations. */
export function buildRunwayStations(lengthM: number, overM = SURFACE_OVER_M): number[] {
  const anchors = [-overM, 0, lengthM, lengthM + overM];
  const out: number[] = [anchors[0]!];
  for (let s = 0; s < anchors.length - 1; s++) {
    const a0 = anchors[s]!;
    const a1 = anchors[s + 1]!;
    const span = a1 - a0;
    const steps = Math.max(1, Math.ceil(span / RUNWAY_STEP_M));
    for (let k = 1; k <= steps; k++) out.push(a0 + (span * k) / steps);
  }
  return out;
}

function runwayTexture(spec: RunwaySpec, totalLengthM: number, maxAniso: number): CanvasTexture {
  if (spec.surface === 'gravel' || spec.surface === 'grass') return looseTexture(spec, totalLengthM, maxAniso, spec.surface);
  const rwLengthM = totalLengthM - SURFACE_OVER_M * 2;
  const big = rwLengthM >= 1600;
  const w = Math.min(Math.round(totalLengthM * PX_PER_M_ALONG), 4096);
  const h = Math.round(spec.widthM * PX_PER_M_ACROSS);
  const sx = w / totalLengthM;
  const sy = h / spec.widthM;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  const nbAsphalt = getEnvImage('runway-asphalt-color');
  if (nbAsphalt) {
    // Tile the mathematically seamless 2K Nano Banana asphalt cleanly without hard-edged per-cell rectangles;
    // the fragment shader applies dual-scale stochastic rotation in world space to prevent any repetition.
    const tileW = Math.max(32, Math.round(24 * sx));
    const tileH = Math.max(32, Math.round(24 * sy));
    const cols = Math.ceil(w / tileW);
    const rows = Math.ceil(h / tileH);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        ctx.drawImage(nbAsphalt, c * tileW, r * tileH, tileW, tileH);
      }
    }
    // Darken bright sRGB asphalt uniformly to authentic dark NATO charcoal tarmac + wheel-track wear & outer shoulder grit
    ctx.fillStyle = 'rgba(12,13,15,0.46)';
    ctx.fillRect(0, 0, w, h);
    const band = ctx.createLinearGradient(0, 0, 0, h);
    band.addColorStop(0, 'rgba(14,14,16,0.34)');
    band.addColorStop(0.12, 'rgba(16,17,19,0.10)');
    band.addColorStop(0.41, 'rgba(8,9,11,0.28)');
    band.addColorStop(0.50, 'rgba(26,27,29,0.06)');
    band.addColorStop(0.59, 'rgba(8,9,11,0.28)');
    band.addColorStop(0.88, 'rgba(16,17,19,0.10)');
    band.addColorStop(1, 'rgba(14,14,16,0.34)');
    ctx.fillStyle = band;
    ctx.fillRect(0, 0, w, h);
  } else {
    // Rich weathered North Atlantic asphalt: multi-scale mottling, subtle centreline wear & weathered outer shoulders.
    const img = ctx.createImageData(w, h);
    for (let j = 0; j < h; j++) {
      const across = Math.abs((j + 0.5) / h - 0.5) * 2; // 0 centre, 1 outer edge
      const shoulder = Math.max(0, (across - 0.88) / 0.12);
      const wheelBand = Math.exp(-Math.pow((across - 0.18) / 0.14, 2));
      for (let i = 0; i < w; i++) {
        const n = fbm(i / 52, j / 12, 3, 5);
        const patch = fbm(i / 140, j / 32, 2, 17);
        const speck = fbm(i / 2.6, j / 2.6, 2, 9);
        // Darker oil/wear along main wheel tracks, slightly warmer weathered grit on the outer shoulder
        const v = 50 + n * 18 + (patch - 0.5) * 14 + speck * 11 - wheelBand * 6 - shoulder * 9;
        const k = (j * w + i) * 4;
        img.data[k] = Math.max(20, Math.min(255, v + shoulder * 6));
        img.data[k + 1] = Math.max(20, Math.min(255, v + shoulder * 4));
        img.data[k + 2] = Math.max(20, Math.min(255, v + 3 - shoulder * 2));
        img.data[k + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  // Subtle concrete/asphalt transverse paving seams every 18 m + occasional dark bitumen crack patches.
  ctx.strokeStyle = 'rgba(20,22,24,0.24)';
  ctx.lineWidth = Math.max(1, 0.35 * sx);
  for (let a = SURFACE_OVER_M; a <= totalLengthM - SURFACE_OVER_M; a += 18) {
    const x = a * sx;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }
  // Longitudinal paving lane seams (typical 7.5 m paver strips)
  ctx.strokeStyle = 'rgba(22,24,26,0.18)';
  ctx.lineWidth = Math.max(1, 0.25 * sy);
  for (const offset of [-15, -7.5, 0, 7.5, 15]) {
    if (Math.abs(offset) >= spec.widthM * 0.46) continue;
    const y = h / 2 + offset * sy;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  const paintCanvas = document.createElement('canvas');
  paintCanvas.width = w;
  paintCanvas.height = h;
  const pCtx = paintCanvas.getContext('2d')!;
  const rect = (alongFrom: number, alongTo: number, acrossFrom: number, acrossTo: number) => {
    pCtx.fillRect(alongFrom * sx, h / 2 - acrossTo * sy, (alongTo - alongFrom) * sx, (acrossTo - acrossFrom) * sy);
  };

  // Yellow overrun blast-pad chevrons on both 60 m overrun pads (NATO airbase look for Keflavik, Akureyri, etc.).
  if (big) {
    pCtx.strokeStyle = 'rgba(218,176,46,0.88)';
    pCtx.lineWidth = Math.max(2, 1.3 * sx);
    const halfW = spec.widthM * 0.42;
    for (const end of [0, 1]) {
      for (let k = 0; k < 3; k++) {
        const apexM = end === 0 ? 14 + k * 16 : totalLengthM - 14 - k * 16;
        const tailM = end === 0 ? apexM - 12 : apexM + 12;
        pCtx.beginPath();
        pCtx.moveTo(tailM * sx, h / 2 - halfW * sy);
        pCtx.lineTo(apexM * sx, h / 2);
        pCtx.lineTo(tailM * sx, h / 2 + halfW * sy);
        pCtx.stroke();
      }
    }
  }

  // Painted white runway markings (positioned cleanly inside the actual runway span [SURFACE_OVER_M .. total - SURFACE_OVER_M]).
  const white = 'rgba(228,228,220,0.92)';
  pCtx.fillStyle = white;
  const half = spec.widthM / 2;
  const r0 = SURFACE_OVER_M;
  const r1 = totalLengthM - SURFACE_OVER_M;
  // Edge lines
  rect(r0, r1, half - 1.8, half - 0.85);
  rect(r0, r1, -half + 0.85, -half + 1.8);
  // Centreline dashes: 30 m long, 20 m gaps, clear of the runway numbers
  for (let a = r0 + 78; a <= r1 - 108; a += 50) rect(a, a + 30, -0.45, 0.45);

  // Threshold piano keys, aiming-point & touchdown-zone bars
  for (const end of [0, 1]) {
    const flip = (a: number) => (end === 0 ? r0 + a : r1 - a);
    const bar = (a0: number, a1: number, c0: number, c1: number) => {
      const p = flip(a0);
      const q = flip(a1);
      rect(Math.min(p, q), Math.max(p, q), c0, c1);
    };
    // Threshold transverse bar + piano keys
    bar(0, 2.2, -half + 1.5, half - 1.5);
    for (let k = -6; k <= 6; k++) {
      if (k === 0) continue;
      const c = k * 3.4 - Math.sign(k) * 1.7;
      if (Math.abs(c) + 1.2 > half - 2.2) continue;
      bar(6, 36, c - 0.9, c + 0.9);
    }
    if (rwLengthM >= 1000) {
      bar(300, 345, 5.5, 8.8);
      bar(300, 345, -8.8, -5.5);
    }
    for (const at of big ? [150, 450, 600] : []) {
      bar(at, at + 22, 5.5, 7.4);
      bar(at, at + 22, 8.4, 10.3);
      bar(at, at + 22, -7.4, -5.5);
      bar(at, at + 22, -10.3, -8.4);
    }
  }

  // Runway numbers: 18 m tall figures about 7 m wide, narrower on small strips
  pCtx.textAlign = 'center';
  pCtx.textBaseline = 'middle';
  const [e0, e1] = spec.ends;
  const label = (text: string, along: number, towardsFar: boolean) => {
    pCtx.save();
    pCtx.translate(along * sx, h / 2);
    pCtx.rotate(towardsFar ? Math.PI / 2 : -Math.PI / 2);
    pCtx.scale((sy / sx) * 0.55 * Math.min(1, spec.widthM / 40), 1);
    pCtx.fillStyle = white;
    pCtx.font = `bold ${Math.round(25 * sx)}px Helvetica, Arial, sans-serif`;
    pCtx.fillText(text, 0, 0);
    pCtx.restore();
  };
  label(e0.id, r0 + 57, true);
  label(e1.id, r1 - 57, false);

  // Height-masked chipped paint wear: aggregate stone peaks show subtle wear-through over painted lines & chevrons.
  const baseData = ctx.getImageData(0, 0, w, h);
  const paintData = pCtx.getImageData(0, 0, w, h);
  const bd = baseData.data;
  const pd = paintData.data;
  for (let i = 0; i < pd.length; i += 4) {
    const pa = pd[i + 3]!;
    if (pa === 0) continue;
    const lum = (bd[i]! * 0.299 + bd[i + 1]! * 0.587 + bd[i + 2]! * 0.114) / 255;
    const peakWear = Math.max(0, Math.min(1, (lum - 0.15) / 0.22));
    const a = (pa / 255) * (0.94 - peakWear * 0.28);
    bd[i] = Math.round(bd[i]! * (1 - a) + pd[i]! * a);
    bd[i + 1] = Math.round(bd[i + 1]! * (1 - a) + pd[i + 1]! * a);
    bd[i + 2] = Math.round(bd[i + 2]! * (1 - a) + pd[i + 2]! * a);
  }
  ctx.putImageData(baseData, 0, 0);

  // Realistic multi-pass streaked touchdown tyre rubber + lineup exhaust darkening OVER the paint!
  for (const end of big ? [0, 1] : []) {
    // Exhaust/oil darkening at takeoff lineup spot
    const lpx = (end === 0 ? r0 + 38 : r1 - 38) * sx;
    const grad = ctx.createRadialGradient(lpx, h / 2, 2, lpx, h / 2, 34 * sx);
    grad.addColorStop(0, 'rgba(14,14,16,0.34)');
    grad.addColorStop(1, 'rgba(14,14,16,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(lpx - 36 * sx, h / 2 - 12 * sy, 72 * sx, 24 * sy);

    // 44 overlapping longitudinal rubber skid streaks fanned across the touchdown zone
    for (let k = 0; k < 44; k++) {
      const h1 = Math.sin((k + 1) * 12.9898 + end * 78.233) * 43758.5453;
      const rA = h1 - Math.floor(h1);
      const h2 = Math.sin((k + 1) * 41.231 + end * 19.71) * 23421.631;
      const rB = h2 - Math.floor(h2);
      const startM = 175 + rA * 390;
      const lenM = 45 + rB * 130;
      const lateralM = (rB - 0.5) * 14.5 + (k % 2 === 0 ? -3.1 : 3.1);
      const x0 = (end === 0 ? r0 + startM : r1 - startM - lenM) * sx;
      const y0 = h / 2 + lateralM * sy;
      const alpha = 0.08 + (1 - Math.abs(lateralM) / 14) * 0.16;
      const sg = ctx.createLinearGradient(x0, y0, x0 + lenM * sx, y0);
      sg.addColorStop(0, 'rgba(12,12,14,0)');
      sg.addColorStop(0.28, `rgba(12,12,14,${alpha.toFixed(3)})`);
      sg.addColorStop(0.75, `rgba(12,12,14,${(alpha * 0.7).toFixed(3)})`);
      sg.addColorStop(1, 'rgba(12,12,14,0)');
      ctx.fillStyle = sg;
      ctx.fillRect(x0, y0 - 0.85 * sy, lenM * sx, 1.7 * sy);
    }
  }

  const t = new CanvasTexture(canvas);
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = maxAniso;
  t.generateMipmaps = true;
  t.minFilter = LinearMipmapLinearFilter;
  return t;
}

/**
 * The height a runway is drawn at, as `runwaySurface` draws it, or null off every runway. The highest one where two cross.
 * Holes in a runway stand on this: the ground's own heights can be half a metre and more below it.
 */
export function drawnRunwayHeight(fields: ReadonlyArray<{ runways: readonly RunwaySpec[] }>, world: World, grid?: WorldGrid | null): (x: number, y: number) => number | null {
  const all = fields.flatMap((f) => f.runways.map((spec, order) => {
    const rw = runwayFrame(spec);
    return { rw, hw: spec.widthM / 2, lift: SURFACE_LIFT_M + order * 0.04, stations: buildRunwayStations(rw.length) };
  }));
  return (x, y) => {
    let top: number | null = null;
    for (const { rw, hw, lift, stations } of all) {
      const along = (x - rw.x0) * rw.ux + (y - rw.y0) * rw.uy;
      const across = (y - rw.y0) * rw.ux - (x - rw.x0) * rw.uy;
      if (Math.abs(across) > hw || along < -SURFACE_OVER_M || along > rw.length + SURFACE_OVER_M) continue;
      const at = (a: number, c: number): number => {
        const px = rw.x0 + rw.ux * a - rw.uy * c;
        const py = rw.y0 + rw.uy * a + rw.ux * c;
        return runwaySurfaceHeight(rw, a, px, py, world, grid, lift);
      };
      const i = Math.max(1, stations.findIndex((s) => s >= along));
      const [a0, a1] = [stations[i - 1]!, stations[i]!];
      const t = (along - a0) / (a1 - a0);
      const c = Math.abs(across) / hw;
      const row = (a: number): number => at(a, 0) * (1 - c) + at(a, across < 0 ? -hw : hw) * c;
      const z = row(a0) * (1 - t) + row(a1) * t;
      top = top === null ? z : Math.max(top, z);
    }
    return top;
  };
}

/**
 * One airfield: PBR runway surfaces with markings, rain puddles & micro-normal detail, runway/PAPI lights, and optional placeholder buildings.
 */
export function buildAirfield(
  specs: RunwaySpec | readonly RunwaySpec[],
  world: World,
  renderer: WebGPURenderer,
  placeholders = true,
  weatherUniforms?: WeatherUniforms,
  grid?: WorldGrid | null,
): Group {
  const list: readonly RunwaySpec[] = Array.isArray(specs) ? (specs as readonly RunwaySpec[]) : [specs as RunwaySpec];
  const group = new Group();
  const pts: number[] = [];
  const cols: number[] = [];
  const strobePts: number[] = [];
  const strobePhases: number[] = [];
  list.forEach((spec, k) => {
    group.add(runwaySurface(spec, k, world, renderer, weatherUniforms, grid));
    if (runwayIsLit(spec)) addRunwayLights(spec, world, grid, k, pts, cols, strobePts, strobePhases);
  });
  if (pts.length > 0) {
    group.add(buildRunwayLightSprites(new Float32Array(pts), new Float32Array(cols)));
  }
  if (strobePts.length > 0) {
    group.add(buildApproachStrobeSprites(new Float32Array(strobePts), new Float32Array(strobePhases)));
  }
  if (placeholders) group.add(placeholderBuildings(list[0]!, world));
  return group;
}

/**
 * The surface of one runway from 60 m before end 0 to 60 m past end 1 (matching where the physics treats the ground as paved).
 * Subdivided every 16 m along and 3 points across + sloped embankment skirts so it conforms tightly to the triangulated
 * terrain mesh and crossing-runway blends with zero burial, zero Z-fighting, and zero floating edge gaps.
 */
function runwaySurface(
  spec: RunwaySpec,
  order: number,
  world: World,
  renderer: WebGPURenderer,
  _weatherUniforms?: WeatherUniforms,
  grid?: WorldGrid | null,
): Mesh {
  const rw = runwayFrame(spec);
  const lift = SURFACE_LIFT_M + order * 0.04;
  const over = SURFACE_OVER_M;
  const total = rw.length + over * 2;
  const lx = -rw.uy;
  const ly = rw.ux;
  const hw = spec.widthM / 2;
  const stations = buildRunwayStations(rw.length, over);
  // 5 columns per station: left skirt, left edge, centerline, right edge, right skirt
  const colsAcross = [
    { across: hw + RUNWAY_SKIRT_W_M, v: 1, drop: RUNWAY_SKIRT_DROP_M },
    { across: hw, v: 1, drop: 0 },
    { across: 0, v: 0.5, drop: 0 },
    { across: -hw, v: 0, drop: 0 },
    { across: -(hw + RUNWAY_SKIRT_W_M), v: 0, drop: RUNWAY_SKIRT_DROP_M },
  ] as const;
  const stride = colsAcross.length;
  const positions: number[] = [];
  const uvs: number[] = [];
  const shoulders: number[] = [];
  const index: number[] = [];
  stations.forEach((along, i) => {
    const u = (along + over) / total;
    for (const c of colsAcross) {
      const x = rw.x0 + rw.ux * along + lx * c.across;
      const y = rw.y0 + rw.uy * along + ly * c.across;
      // Anchor the outer skirt edge to the inner shoulder height minus skirt drop so it embeds smoothly into the ground.
      const sampleAcross = c.drop > 0 ? Math.sign(c.across) * hw : c.across;
      const sx = rw.x0 + rw.ux * along + lx * sampleAcross;
      const sy = rw.y0 + rw.uy * along + ly * sampleAcross;
      const z = runwaySurfaceHeight(rw, along, sx, sy, world, grid, lift) - c.drop;
      positions.push(x, z, -y);
      uvs.push(u, c.v);
      shoulders.push(c.drop > 0 ? 1 : 0);
    }
    if (i > 0) {
      const r0 = (i - 1) * stride;
      const r1 = i * stride;
      for (let j = 0; j < stride - 1; j++) {
        const a = r0 + j;
        const b = r0 + j + 1;
        const c = r1 + j;
        const d = r1 + j + 1;
        index.push(a, b, c, c, b, d);
      }
    }
  });
  const geom = new BufferGeometry();
  geom.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  geom.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
  geom.setAttribute('aShoulder', new BufferAttribute(new Float32Array(shoulders), 1));
  geom.setIndex(index);
  geom.computeVertexNormals();
  const tex = runwayTexture(spec, total, renderer.getMaxAnisotropy());
  const isPaved = (spec.surface ?? 'asphalt') === 'asphalt';
  const detailTex = runwayDetailTexture();
  const factor = -6 - order * 2;
  const units = -8 - order * 2;

  // Physical (not Standard) so the painted-sky specular can be turned down where the wet surface mirrors the real picture instead (Build G3).
  const mat = new MeshPhysicalNodeMaterial({
    map: tex,
    roughness: isPaved ? 0.82 : 0.92,
    metalness: isPaved ? 0.05 : 0.01,
    envMapIntensity: isPaved ? 1.15 : 0.45,
    side: DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: factor,
    polygonOffsetUnits: units,
  });

  const texNode = texture(tex);
  const detailTexNode = texture(detailTex);
  const pavedVal = isPaved ? 1.0 : 0.0;
  // Variance-preserving dual-scale rotated detail sampling eliminates 3 km tarmac repetition.
  const rwDetA = stochasticTileNode(detailTexNode, positionWorld.xz, 24.0, 63.0, vec4(0.5, 0.5, 0.80, 0.5));
  const rwDetB = detailTexNode.sample(positionWorld.xz.div(71.0).add(vec2(0.37, 0.61)));
  const rwWet = clamp(wxTslUniforms.light.w, 0.0, 1.0);
  const rwPuddle = smoothstep(0.50, 0.78, rwDetB.a.mul(0.68).add(rwDetA.a.mul(0.32))).mul(rwWet).mul(pavedVal);
  // Plowed snow berms strictly on the unpaved outer embankment skirt outside the runway edge lines
  const rwShoulder = attribute('aShoulder', 'float');
  const rwShoulderSnow = smoothstep(0.28, 0.82, rwShoulder.add(rwDetB.b.sub(0.5).mul(0.35)))
    .mul(clamp(climateTslUniforms.roadSnow, 0.0, 1.0));

  // Porosity-based tarmac wetness darkening (porous bitumen darkens nonlinearly as pores fill).
  const rwDryCol = texNode.sample(uv()).rgb.mul(mix(0.90, 1.10, rwDetA.b));
  const rwPorousWet = pow(rwDryCol.max(vec3(0.002)), vec3(float(1.0).add(rwWet.mul(isPaved ? 0.42 : 0.25))));
  const rwBaseCol = mix(rwDryCol, rwPorousWet, rwWet.mul(0.85))
    .mul(mix(1.0, 0.62, rwWet.mul(isPaved ? 0.72 : 0.42).add(rwPuddle.mul(0.24))));
  const rwSnowCol = mix(vec3(0.74, 0.81, 0.90), vec3(0.91, 0.94, 0.97), rwDetA.b);
  mat.colorNode = mix(rwBaseCol, rwSnowCol, rwShoulderSnow.mul(0.88));
  const baseRough = isPaved ? 0.82 : 0.92;
  const rMid = mix(float(baseRough).mul(mix(0.84, 1.08, rwDetA.b)), float(isPaved ? 0.24 : 0.42), rwWet.mul(0.78));
  const rwSlope = rwDetA.rg
    .mul(2.0)
    .sub(1.0)
    .mul(isPaved ? 0.055 : 0.10) // paving is flat to a degree or so: steeper bumps break up into lit and unlit blots when the sun is low
    .add(rwDetB.rg.mul(2.0).sub(1.0).mul(isPaved ? 0.02 : 0.05))
    .mul(float(1.0).sub(rwPuddle.mul(0.92)));
  const rwToksvig = clamp(dot(rwSlope, rwSlope).mul(0.85), 0.0, 0.12).mul(float(1.0).sub(rwPuddle));
  const rwRoughClean = clamp(sqrt(rMid.mul(rMid).add(rwToksvig)), 0.05, 0.96);
  mat.roughnessNode = mix(mix(rwRoughClean, float(0.055), rwPuddle), float(0.50), rwShoulderSnow.mul(0.80));
  mat.normalNode = transformNormalToView(normalize(normalWorldGeometry.add(vec3(rwSlope.x, 0.0, rwSlope.y))));
  const vOcRel = positionWorld.sub(cameraPosition);
  const trueY = positionWorld.y.add(planetCurvatureDropNode(positionWorld.xz));
  const groundSun = wxGroundSunVisNode(vec2(vOcRel.x, vOcRel.z.negate()), trueY);
  mat.positionNode = applyPlanetCurvatureLocalNode(positionLocal);
  mat.receivedShadowNode = Fn(([s]: [TslVal]) => s.mul(mix(0.18, 1.0, groundSun))) as never;
  // Build G3: a wet paved runway mirrors last frame's picture (sky, lights, aircraft, buildings): fully in puddles, as a sheen on the wet film.
  const rwMirror = clamp(rwPuddle.add(rwWet.mul(0.45).mul(pavedVal)), 0.0, 1.0);
  const rwMirrorN = normalize(normalWorldGeometry.add(vec3(rwSlope.x.mul(0.35), 0.0, rwSlope.y.mul(0.35))));
  const rwRefl = wetGroundReflection(vOcRel, rwMirrorN, rwMirror).toVar();
  mat.emissiveNode = rwRefl.xyz;
  mat.specularIntensityNode = float(1.0).sub(rwRefl.w.mul(0.6));

  const mesh = new Mesh(geom, mat);
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  mesh.renderOrder = 2 + order;
  return mesh;
}

/** Edge lights every 60 m, green/red threshold bars, 4-light PAPI glideslope bars, and ALSF-2 sequenced approach lights on major paved runways. */
function addRunwayLights(
  spec: RunwaySpec,
  world: World,
  grid: WorldGrid | null | undefined,
  order: number,
  pts: number[],
  cols: number[],
  strobePts: number[],
  strobePhases: number[],
): void {
  const rw = runwayFrame(spec);
  const lx = -rw.uy;
  const ly = rw.ux;
  const hw = spec.widthM / 2;
  const lift = SURFACE_LIFT_M + order * 0.04;
  const corner = (along: number, across: number): [number, number, number] => {
    const x = rw.x0 + rw.ux * along + lx * across;
    const y = rw.y0 + rw.uy * along + ly * across;
    return [x, runwaySurfaceHeight(rw, along, x, y, world, grid, lift), -y];
  };
  const { edge, green, red } = LIGHT_COLOURS;
  for (let along = 0; along <= rw.length; along += 60) {
    for (const side of [1, -1]) {
      const [x, y, z] = corner(along, side * (hw + 1.5));
      pts.push(x, y + 0.35, z);
      cols.push(edge.r, edge.g, edge.b);
    }
  }
  for (let across = -hw; across <= hw; across += 3) {
    const [x1, y1, z1] = corner(-1, across);
    pts.push(x1, y1 + 0.3, z1);
    cols.push(green.r, green.g, green.b);
    const [x2, y2, z2] = corner(rw.length + 1, across);
    pts.push(x2, y2 + 0.3, z2);
    cols.push(red.r, red.g, red.b);
  }
  // 4-light PAPI glideslope bar (2 white + 2 red) on the left side 300 m past each threshold on major paved runways
  if (rw.length >= 1200) {
    for (const end of [0, 1]) {
      const along = end === 0 ? 300 : rw.length - 300;
      const sideSign = end === 0 ? 1 : -1;
      for (let k = 0; k < 4; k++) {
        const [x, y, z] = corner(along, sideSign * (hw + 12 + k * 7.5));
        pts.push(x, y + 0.55, z);
        const c = k < 2 ? edge : red;
        cols.push(c.r, c.g, c.b);
      }
    }
  }
  // ALSF-2 Approach Lighting System + Sequenced "Running Rabbit" Strobes on major military/instrument runways (>= 1,600 m)
  if (rw.length >= 1600) {
    // Set into the paving where a ramp or taxiway lies in front of the runway, on short posts elsewhere.
    const post = (x: number, y: number, h: number): number => world.groundHeight(x, y) + (world.surfaceAt(x, y).kind === 'asphalt' ? 0.4 : h);
    const STATIONS = 16; // 600 m out to 60 m before threshold
    for (const end of [0, 1]) {
      const dir = end === 0 ? -1 : 1; // direction extending outward from threshold
      const baseAlong = end === 0 ? 0 : rw.length;
      for (let i = 0; i < STATIONS; i++) {
        const frac = i / (STATIONS - 1); // 0 = outer 600 m, 1 = inner 60 m
        const distOut = 600 - frac * 540;
        const along = baseAlong + dir * distOut;
        const gx = rw.x0 + rw.ux * along;
        const gy = rw.y0 + rw.uy * along;
        const groundY = world.groundHeight(gx, gy);
        // Skip approach lights that would float out over deep water (coastal runways)
        if (groundY < 0.5) continue;

        // 3-light white centerline barrette every station
        for (const off of [-3.2, 0, 3.2]) {
          const ax = gx + lx * off;
          const ay = gy + ly * off;
          pts.push(ax, post(ax, ay, 1.2), -ay);
          cols.push(edge.r, edge.g, edge.b);
        }
        // 300 m decision crossbar (wide white horizontal bar)
        if (Math.abs(distOut - 300) < 20) {
          for (const off of [-18, -13, -8, 8, 13, 18]) {
            const ax = gx + lx * off;
            const ay = gy + ly * off;
            pts.push(ax, post(ax, ay, 1.35), -ay);
            cols.push(edge.r, edge.g, edge.b);
          }
        }
        // Red side-row barrettes in the final 240 m
        if (distOut <= 240) {
          for (const side of [-1, 1]) {
            const ax = gx + lx * (side * (hw * 0.58));
            const ay = gy + ly * (side * (hw * 0.58));
            pts.push(ax, post(ax, ay, 1.1), -ay);
            cols.push(red.r, red.g, red.b);
          }
        }
        // Sequenced "Running Rabbit" condenser-discharge strobe on centerline (phase 0 -> 1 races into threshold!)
        strobePts.push(gx, post(gx, gy, 1.75), -gy);
        strobePhases.push(frac * 0.88);
      }
    }
  }
}

/** A handful of boxes standing in for the terminal, hangars and control tower. */
function placeholderBuildings(spec: RunwaySpec, world: World): Group {
  const g = new Group();
  const rw = runwayFrame(spec);
  const concrete = new MeshStandardNodeMaterial({ color: '#8d8f90', roughness: 0.88, metalness: 0.04 });
  const roof = new MeshStandardNodeMaterial({ color: '#5f6b73', roughness: 0.55, metalness: 0.35 });
  const glass = new MeshStandardNodeMaterial({ color: '#2b3d4a', roughness: 0.14, metalness: 0.82 });
  const curvedPos = applyPlanetCurvatureLocalNode(positionLocal);
  concrete.positionNode = curvedPos;
  roof.positionNode = curvedPos;
  glass.positionNode = curvedPos;
  const place = (along: number, across: number, len: number, wid: number, hei: number, mat = concrete, yaw = 0) => {
    const x = rw.x0 + rw.ux * along + -rw.uy * across;
    const y = rw.y0 + rw.uy * along + rw.ux * across;
    const base = Math.min(world.groundHeight(x, y), world.groundHeight(x + 20, y), world.groundHeight(x - 20, y), world.groundHeight(x, y + 20), world.groundHeight(x, y - 20));
    const mesh = new Mesh(new BoxGeometry(len, hei, wid), mat);
    mesh.rotation.y = Math.atan2(rw.uy, rw.ux) + yaw;
    mesh.position.set(x, base + hei / 2 - 0.3, -y);
    g.add(mesh);
    return mesh;
  };
  place(1100, -260, 220, 55, 14);
  place(1500, -300, 90, 70, 12, roof);
  place(560, -320, 120, 80, 16, roof);
  place(-300, -330, 140, 90, 18, roof);
  place(-760, -300, 110, 60, 12);
  place(2150, -280, 160, 60, 11, roof);
  place(980, -190, 12, 12, 20, concrete);
  const cab = place(980, -190, 16, 16, 4, glass);
  cab.position.y += 20;
  for (let k = 0; k < 4; k++) {
    const x = rw.x0 + rw.ux * (300 + k * 45) + -rw.uy * 380;
    const y = rw.y0 + rw.uy * (300 + k * 45) + rw.ux * 380;
    const tank = new Mesh(new CylinderGeometry(16, 16, 14, 20), concrete);
    tank.position.set(x, world.groundHeight(x, y) + 6, -y);
    g.add(tank);
  }
  return g;
}
