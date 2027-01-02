import {
  BoxGeometry, BufferAttribute, BufferGeometry, CanvasTexture, ClampToEdgeWrapping, CylinderGeometry, DataTexture, DoubleSide, Group, LinearFilter,
  LinearMipmapLinearFilter, Mesh, RGBAFormat, RepeatWrapping, SRGBColorSpace, Texture, UnsignedByteType, Vector2,
} from 'three';
import { MeshPhysicalNodeMaterial, MeshStandardNodeMaterial, type WebGPURenderer } from 'three/webgpu';
import {
  abs, attribute, cameraPosition, clamp, dot, exp, float, Fn, floor, fract, fwidth, length, max, min, mix, normalWorldGeometry, normalize, positionLocal,
  positionWorld, pow, reflect, smoothstep, sqrt, step, texture, transformNormalToView, uniform, uv, varying, vec2, vec3, vec4,
} from 'three/tsl';
import { runwayFrame, runwayPlaneHeight, type RunwayFrame, type RunwaySpec, type RunwaySurface, type World } from '../sim';
import type { WorldGrid } from '../world/grid';
import { meshHeightAt } from '../world/tileMesh';
import { fbm } from './noise';
import { joinParts } from './joinParts';
import { LIGHT_COLOURS, buildApproachStrobeSprites, buildRunwayLightSprites } from './runwayLights';
import { getEnvImage, getEnvTexture } from './textureLoader';
import { applyPlanetCurvatureLocalNode, atmoUniforms, planetCurvatureDropNode } from './tsl/atmosphereNodes';
import { climateTslUniforms } from './tsl/climateNodes';
import { gnoise2Node, hash21Node, stochasticTileNode, type TslVal } from './tsl/noiseNodes';
import { wetGroundReflection } from './wetReflection';
import { wxGroundSunVisNode, wxTslUniforms } from './tsl/weatherNodes';
import type { WeatherUniforms } from './weatherUniforms';
import { offsetUnits } from './depthDir';

// PBR runway surfaces with full-resolution multi-scale Nano Banana asphalt, paver lanes, bitumen tar-snakes, repair patches,
// fwidth-antialiased ICAO markings, crisp designator numbers, anisotropic touchdown rubber, dual-lobe wet reflections,
// wet light-streak reflections, flush inset centerline lights, and PAPI/ALSF-2 lighting.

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
/** Beyond its edge paving goes on for this far, level, and fades out over the grass, earth or snow: see pavingCover. It must not sink: from low down its slope hides behind a hard edge. */
export const PAVING_FRINGE_M = 2.2;
/** The rim of paving is drawn before every other see-through thing (shade, lamp light, holes, paint). */
export const PAVING_ORDER = -3;

/** How much paving still shows (1 to 0) at a point `out` metres beyond its edge: an uneven, soft rim, softer where snow has drifted against it. */
export function pavingCover(out: TslVal): TslVal {
  const p = positionWorld.xz as unknown as TslVal;
  const uneven = gnoise2Node(p.div(6.5)).mul(0.45).add(gnoise2Node(p.div(1.4)).mul(0.35)).add(gnoise2Node(p.div(0.3)).mul(0.2));
  const rim = mix(0.2, 1.55, smoothstep(0.2, 0.8, uneven));
  const soft = mix(0.2, 0.7, clamp(climateTslUniforms.roadSnow, 0.0, 1.0));
  const shows = float(1.0).sub(smoothstep(rim.sub(soft), rim.add(soft), out));
  return out.lessThanEqual(0.0).select(float(1.0), shows.mul(float(1.0).sub(smoothstep(PAVING_FRINGE_M - 0.4, PAVING_FRINGE_M - 0.05, out))));
}

/**
 * The soft rim of a piece of paving: a second mesh on the same corners, looking exactly like it but fading out. Only this narrow band is see-through.
 * The paving itself stays solid, so the ground under it is never shaded, and the rim writes no depth, so it can't cut the glow of lamps behind it.
 */
export function pavingRim(paving: Mesh, index: number[], mat: MeshPhysicalNodeMaterial): Mesh {
  const geom = new BufferGeometry();
  for (const [name, attr] of Object.entries(paving.geometry.attributes)) geom.setAttribute(name, attr);
  geom.setIndex(index);
  geom.boundingSphere = paving.geometry.boundingSphere;
  const rim = new Mesh(geom, mat);
  rim.name = 'paving-rim';
  rim.receiveShadow = true;
  rim.frustumCulled = paving.frustumCulled;
  rim.renderOrder = PAVING_ORDER;
  return rim;
}

/** The look of `paving` for its rim; `out` = metres beyond the edge. */
export function pavingRimMaterial(paving: MeshPhysicalNodeMaterial, out: TslVal): MeshPhysicalNodeMaterial {
  const mat = paving.clone();
  mat.transparent = true;
  mat.depthWrite = false;
  mat.forceSinglePass = true;
  mat.opacityNode = pavingCover(out);
  return mat;
}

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

/**
 * Crisp 512x256 RGBA coverage mask for a paved runway's two threshold designator numbers (left half = end 0, right half = end 1).
 * Each half covers a 32 m x 32 m runway box (~8 px/m) in condensed ICAO Annex 14 runway block proportions.
 */
function runwayDesignatorTexture(spec: RunwaySpec, maxAniso: number): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 512, 256);
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const drawHalf = (text: string, cx: number) => {
    ctx.save();
    ctx.translate(cx, 128);
    // Tall condensed ICAO proportions: ~18 m tall x ~11 m wide inside the 32 m x 32 m patch
    const wScale = text.length >= 3 ? 0.50 : 0.62;
    ctx.scale(wScale, 1.48);
    ctx.font = 'bold 104px "Helvetica Neue", Helvetica, Arial, sans-serif';
    ctx.fillText(text, 0, 2);
    ctx.restore();
  };
  drawHalf(spec.ends[0].id, 128);
  drawHalf(spec.ends[1].id, 384);
  const t = new CanvasTexture(canvas);
  t.wrapS = ClampToEdgeWrapping;
  t.wrapT = ClampToEdgeWrapping;
  t.anisotropy = maxAniso;
  t.generateMipmaps = true;
  t.minFilter = LinearMipmapLinearFilter;
  t.magFilter = LinearFilter;
  return t;
}

/**
 * Shared 1x1 fallback when `runway-asphalt-color.webp` isn't preloaded (e.g., isolated unit environment).
 */
let fallbackAsphaltTex: DataTexture | null = null;
function fallbackAsphaltTexture(): DataTexture {
  if (fallbackAsphaltTex) return fallbackAsphaltTex;
  const t = new DataTexture(new Uint8Array([90, 91, 94, 255]), 1, 1, RGBAFormat, UnsignedByteType);
  t.colorSpace = SRGBColorSpace;
  t.wrapS = RepeatWrapping;
  t.wrapT = RepeatWrapping;
  t.minFilter = LinearFilter;
  t.magFilter = LinearFilter;
  t.needsUpdate = true;
  fallbackAsphaltTex = t;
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
    group.add(...runwaySurface(spec, k, world, renderer, weatherUniforms, grid));
    if (runwayIsLit(spec)) {
      addRunwayLights(spec, world, grid, k, pts, cols, strobePts, strobePhases);
      addRunwayStructures(spec, world, grid, k, group);
    }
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

/** Runways with the same look share their drawing programs: what `runwaySurface` decides in code, not by numbers. Keep the two in step. */
function runwayLook(spec: RunwaySpec, order: number): string {
  const len = runwayFrame(spec).length;
  return [spec.surface ?? 'asphalt', runwayIsLit(spec), spec.widthM >= 52, len >= 1000, len >= 1600, order].join();
}

/** One runway surface of each look in the country, for preparing their shaders while loading. */
export function runwaySamples(fields: ReadonlyArray<{ runways: readonly RunwaySpec[] }>, world: World, renderer: WebGPURenderer, grid?: WorldGrid | null): Group {
  const group = new Group();
  const seen = new Set<string>();
  for (const f of fields) f.runways.forEach((spec, order) => {
    const look = runwayLook(spec, order);
    if (seen.has(look)) return;
    seen.add(look);
    group.add(...runwaySurface(spec, order, world, renderer, undefined, grid));
  });
  return group;
}

/**
 * The surface of one runway from 60 m before end 0 to 60 m past end 1 (matching where the physics treats the ground as paved).
 * Subdivided every 16 m along and 3 points across, with a fringe that fades out all round, so it conforms tightly to the triangulated
 * terrain mesh and crossing-runway blends with zero burial, zero Z-fighting, and zero floating edge gaps.
 */
function runwaySurface(
  spec: RunwaySpec,
  order: number,
  world: World,
  renderer: WebGPURenderer,
  _weatherUniforms?: WeatherUniforms,
  grid?: WorldGrid | null,
): Mesh[] {
  const rw = runwayFrame(spec);
  const lift = SURFACE_LIFT_M + order * 0.04;
  const over = SURFACE_OVER_M;
  const total = rw.length + over * 2;
  const lx = -rw.uy;
  const ly = rw.ux;
  const hw = spec.widthM / 2;
  const paved = buildRunwayStations(rw.length, over);
  const stations = [paved[0]! - PAVING_FRINGE_M, ...paved, paved[paved.length - 1]! + PAVING_FRINGE_M];
  // 5 columns per station: left fringe, left edge, centerline, right edge, right fringe
  const colsAcross = [
    { across: hw + PAVING_FRINGE_M, v: 1 },
    { across: hw, v: 1 },
    { across: 0, v: 0.5 },
    { across: -hw, v: 0 },
    { across: -(hw + PAVING_FRINGE_M), v: 0 },
  ] as const;
  const stride = colsAcross.length;
  const positions: number[] = [];
  const uvs: number[] = [];
  const coords: number[] = [];
  const index: number[] = [];
  const rimIndex: number[] = [];
  stations.forEach((along, i) => {
    const u = (along + over) / total;
    for (const c of colsAcross) {
      const x = rw.x0 + rw.ux * along + lx * c.across;
      const y = rw.y0 + rw.uy * along + ly * c.across;
      const z = runwaySurfaceHeight(rw, along, x, y, world, grid, lift);
      positions.push(x, z, -y);
      uvs.push(u, c.v);
      coords.push(along, c.across);
    }
    if (i > 0) {
      const r0 = (i - 1) * stride;
      const r1 = i * stride;
      for (let j = 0; j < stride - 1; j++) {
        const a = r0 + j;
        const b = r0 + j + 1;
        const c = r1 + j;
        const d = r1 + j + 1;
        const onRim = j === 0 || j === stride - 2 || i === 1 || i === stations.length - 1;
        (onRim ? rimIndex : index).push(a, b, c, c, b, d);
      }
    }
  });
  const geom = new BufferGeometry();
  geom.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  geom.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
  geom.setAttribute('aRunwayCoord', new BufferAttribute(new Float32Array(coords), 2));
  geom.setIndex([...index, ...rimIndex]);
  geom.computeVertexNormals(); // with the rim, so the light doesn't change where the two meet
  geom.setIndex(index);
  const isPaved = (spec.surface ?? 'asphalt') === 'asphalt';
  const maxAniso = renderer.getMaxAnisotropy();
  const looseTex = !isPaved ? looseTexture(spec, total, maxAniso, spec.surface === 'grass' ? 'grass' : 'gravel') : null;
  const detailTex = runwayDetailTexture();
  const factor = -6 - order * 2;
  const units = -8 - order * 2;

  // Physical (not Standard) so the painted-sky specular can be turned down where the wet surface mirrors the real picture instead (Build G3).
  const mat = new MeshPhysicalNodeMaterial({
    ...(looseTex ? { map: looseTex } : {}),
    roughness: isPaved ? 0.84 : 0.92,
    metalness: isPaved ? 0.04 : 0.01,
    envMapIntensity: isPaved ? 1.15 : 0.45,
    side: DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: factor,
    polygonOffsetUnits: offsetUnits(units),
  });

  // What differs from runway to runway goes in as numbers the chip is given, never written into the program: then every runway shares a few programs,
  // and a new airfield coming into view doesn't hold up the picture while its own is built.
  const own = (v: number): TslVal => uniform(v) as unknown as TslVal;
  const uHw = own(hw);
  const uRwLen = own(rw.length);
  const detailTexNode = texture(detailTex);
  const rc = varying(attribute('aRunwayCoord', 'vec2')) as unknown as TslVal;
  const along = rc.x;
  const across = rc.y;
  const absAcross = abs(across);
  const vOcRel = positionWorld.sub(cameraPosition);
  const distXZ = length(vOcRel.xz);
  const rwWet = clamp(wxTslUniforms.light.w, 0.0, 1.0);

  if (isPaved && looseTex === null) {
    // Full-resolution multi-scale Nano Banana 3 asphalt + analytical construction joints, tar snakes, rubber & ICAO markings.
    const asphaltTex = getEnvTexture('runway-asphalt-color') ?? fallbackAsphaltTexture();
    const asphaltTexNode = texture(asphaltTex);
    const desigTexNode = texture(runwayDesignatorTexture(spec, maxAniso));
    const microFade = float(1.0).sub(smoothstep(18.0, 95.0, distXZ));

    const asphMicro = stochasticTileNode(asphaltTexNode, positionWorld.xz, 4.2, 15.0, vec4(0.102, 0.102, 0.102, 1.0)).rgb;
    const asphMeso = stochasticTileNode(asphaltTexNode, positionWorld.xz, 18.5, 53.0, vec4(0.102, 0.102, 0.102, 1.0)).rgb;
    const asphSample = mix(asphMeso, asphMicro.mul(0.58).add(asphMeso.mul(0.42)), microFade);
    const detMicro = stochasticTileNode(detailTexNode, positionWorld.xz, 4.2, 15.0, vec4(0.5, 0.5, 0.80, 0.5));
    const detMeso = stochasticTileNode(detailTexNode, positionWorld.xz, 18.5, 53.0, vec4(0.5, 0.5, 0.80, 0.5));
    const detMacro = detailTexNode.sample(positionWorld.xz.div(68.0).add(vec2(0.37, 0.61)));
    const detBlend = mix(detMeso, detMicro, microFade);

    // Calibrated weathered basalt asphalt (sRGB 0.35 -> ~0.10 linear; slightly cool basaltic grey)
    const rwLen = uRwLen;
    const usableHalfM = spec.widthM >= 52 ? hw - 3.5 : hw - 1.2;
    const usableHw = own(usableHalfM);
    const outerShoulder = smoothstep(usableHw.sub(0.1), usableHw.add(0.3), absAcross);

    // Paver lanes (4.5 m longitudinal strips), cold seams, 24 m transverse joints & resurfaced patches
    const laneCoord = across.div(4.5).add(0.5);
    const laneIdx = floor(laneCoord);
    const laneTone = mix(float(0.92), float(1.08), hash21Node(vec2(laneIdx, 1.3)));
    const fAcross = fwidth(across);
    const fAlong = fwidth(along);
    const laneDist = abs(fract(laneCoord).sub(0.5)).mul(4.5);
    const coldJoint = float(1.0).sub(smoothstep(0.025, float(0.065).add(fAcross), laneDist));
    const transDist = abs(fract(along.div(24.0).add(0.5)).sub(0.5)).mul(24.0);
    const transJoint = float(1.0).sub(smoothstep(0.02, float(0.055).add(fAlong), transDist));
    const patchCell = vec2(floor(along.div(28.0)), laneIdx);
    const isPatch = step(0.86, hash21Node(patchCell));

    // Bitumen tar-sealant cracks ("tar snakes") in localized aging clusters: warped hairline ribbons
    const crackZone = smoothstep(0.46, 0.72, gnoise2Node(vec2(along, across).div(22.0)));
    const cWarp = gnoise2Node(vec2(along, across).mul(0.95)).sub(0.5).mul(0.22);
    const cRidge1 = abs(gnoise2Node(vec2(along.mul(0.14), across.mul(0.22)).add(vec2(3.1, 7.4)).add(cWarp)).sub(0.5));
    const cRidge2 = abs(gnoise2Node(vec2(along.mul(0.26), across.mul(0.11)).add(vec2(17.3, 4.9)).sub(cWarp)).sub(0.5));
    const cWidth = float(0.0045).add(max(fAcross, fAlong).mul(0.0025));
    const tarSnake = max(
      float(1.0).sub(smoothstep(0.0015, cWidth, cRidge1)),
      float(1.0).sub(smoothstep(0.0015, cWidth, cRidge2)),
    ).mul(crackZone);

    // Base weathered basalt asphalt (~0.086 linear mean so white markings, black rubber streaks & tar snakes all have rich contrast)
    let asphCol: TslVal = asphSample.mul(vec3(0.84, 0.86, 0.90)).mul(laneTone);
    asphCol = asphCol.mul(mix(1.0, 0.78, isPatch.mul(0.85)));
    asphCol = asphCol.mul(mix(1.0, 0.84, clamp(coldJoint.add(transJoint.mul(0.65)), 0.0, 1.0)));
    asphCol = mix(asphCol, asphCol.mul(vec3(0.90, 0.86, 0.80)), outerShoulder.mul(0.65));
    asphCol = mix(asphCol, vec3(0.015, 0.016, 0.018), tarSnake.mul(0.58));

    // Analytical fwidth-antialiased ICAO markings (all inside the edge lines, so none on the fringe)
    const aaBand = (dist: TslVal, halfW: TslVal | number, fw: TslVal): TslVal => {
      const hVal = typeof halfW === 'number' ? float(halfW) : halfW;
      const f = max(fw, 0.002);
      return clamp(hVal.sub(abs(dist)).div(f).add(0.5), 0.0, 1.0).mul(min(float(1.0), hVal.mul(2.0).div(f)));
    };
    const aaRect = (
      a: TslVal, a0: TslVal | number, a1: TslVal | number,
      c: TslVal, c0: TslVal | number, c1: TslVal | number,
    ): TslVal => {
      const na0 = typeof a0 === 'number' ? float(a0) : a0;
      const na1 = typeof a1 === 'number' ? float(a1) : a1;
      const nc0 = typeof c0 === 'number' ? float(c0) : c0;
      const nc1 = typeof c1 === 'number' ? float(c1) : c1;
      return aaBand(a.sub(na0.add(na1).mul(0.5)), na1.sub(na0).mul(0.5), fAlong)
        .mul(aaBand(c.sub(nc0.add(nc1).mul(0.5)), nc1.sub(nc0).mul(0.5), fAcross));
    };

    const inRunway = step(0.0, along).mul(step(along, rwLen));
    const fromEnd = min(along, rwLen.sub(along));
    const insideUsable = step(absAcross, usableHw);

    // Side edge lines (`0.90 m` wide inside usable edges)
    let whiteMask: TslVal = aaBand(absAcross.sub(usableHw.sub(0.90)), 0.45, fAcross).mul(inRunway);
    // Centerline dashes (30 m dash / 20 m gap past runway numbers)
    const clDash = step(0.4, fract(along.sub(78.0).div(50.0).add(0.0)).lessThan(0.6).select(float(1.0), float(0.0)));
    const clBand = aaBand(across, 0.45, fAcross).mul(step(78.0, fromEnd)).mul(clDash).mul(inRunway);
    whiteMask = max(whiteMask, clBand);

    // Threshold bar (`0..2.2 m`) + ICAO piano keys (`6..36 m`, 3.4 m pitch, 1.8 m wide, skipping inner 1.7 m center gap)
    const threshBar = aaRect(fromEnd, 0.2, 2.2, absAcross, 0.0, usableHw.sub(1.2));
    const keyPeriod = abs(fract(absAcross.div(3.4)).sub(0.5)).mul(3.4);
    const keyBars = aaBand(keyPeriod, 0.90, fAcross)
      .mul(aaBand(fromEnd.sub(21.0), 15.0, fAlong))
      .mul(step(3.6, absAcross))
      .mul(step(absAcross, usableHw.sub(2.0)));
    whiteMask = max(whiteMask, max(threshBar, keyBars).mul(inRunway));

    // Aiming point blocks (`300..345 m`) + TDZ bar groups (`150, 450, 600, 750 m`)
    if (rw.length >= 1000) {
      const aimOuter = Math.min(12.2, usableHalfM - 2.5);
      const aimInner = Math.min(6.0, aimOuter - 2.8);
      whiteMask = max(whiteMask, aaRect(fromEnd, 300.0, 345.0, absAcross, own(aimInner), own(aimOuter)).mul(inRunway));
    }
    if (rw.length >= 1600) {
      const tdz3 = aaRect(fromEnd, 150.0, 172.5, absAcross, 5.5, 7.3)
        .max(aaRect(fromEnd, 150.0, 172.5, absAcross, 8.5, 10.3))
        .max(aaRect(fromEnd, 150.0, 172.5, absAcross, 11.5, 13.3));
      const tdz2 = aaRect(fromEnd, 450.0, 472.5, absAcross, 5.5, 7.3)
        .max(aaRect(fromEnd, 450.0, 472.5, absAcross, 8.5, 10.3))
        .max(aaRect(fromEnd, 600.0, 622.5, absAcross, 5.5, 7.3))
        .max(aaRect(fromEnd, 600.0, 622.5, absAcross, 8.5, 10.3));
      const tdz1 = aaRect(fromEnd, 750.0, 772.5, absAcross, 5.5, 7.3)
        .max(aaRect(fromEnd, 900.0, 922.5, absAcross, 5.5, 7.3));
      whiteMask = max(whiteMask, max(tdz3, max(tdz2, tdz1)).mul(inRunway));
    }

    // Runway numbers (end 0 at along 40..72, end 1 at rwLen - 72..rwLen - 40; left/right mapped upright per approach)
    const u0 = clamp(float(16.0).sub(across).div(32.0), 0.0, 1.0).mul(0.496).add(0.002);
    const v0 = clamp(along.sub(40.0).div(32.0), 0.002, 0.998);
    const box0 = step(40.0, along).mul(step(along, 72.0)).mul(step(absAcross, 16.0));
    const u1 = clamp(across.add(16.0).div(32.0), 0.0, 1.0).mul(0.496).add(0.502);
    const v1 = clamp(uRwLen.sub(40.0).sub(along).div(32.0), 0.002, 0.998);
    const box1 = step(uRwLen.sub(72.0), along).mul(step(along, uRwLen.sub(40.0))).mul(step(absAcross, 16.0));
    const numAlpha = max(desigTexNode.sample(vec2(u0, v0)).a.mul(box0), desigTexNode.sample(vec2(u1, v1)).a.mul(box1)).mul(inRunway);
    whiteMask = max(whiteMask, numAlpha);

    // Yellow markings: overrun blast-pad chevrons + outer shoulder chevrons on wide NATO runways
    let yellowMask: TslVal = float(0.0);
    if (rw.length >= 1600) {
      const fromOver = max(along.negate(), along.sub(rwLen));
      const inOverrun = step(0.8, fromOver).mul(step(fromOver, 58.0)).mul(step(absAcross, usableHw.sub(1.2)));
      const chevCoord = fromOver.sub(absAcross);
      const chevPhase = fract(chevCoord.div(16.0)).sub(0.5).mul(16.0);
      const chevBars = aaBand(chevPhase, 0.65, max(fAlong, fAcross))
        .mul(step(2.0, chevCoord)).mul(step(chevCoord, 44.0)).mul(inOverrun);
      yellowMask = max(yellowMask, chevBars);

      if (spec.widthM >= 52) {
        // 45-degree yellow shoulder chevrons along the paved outer shoulder outside usable edge lines
        const shPhase = fract(along.add(absAcross).div(32.0)).sub(0.5).mul(32.0);
        const shBars = aaBand(shPhase, 0.50, max(fAlong, fAcross))
          .mul(step(usableHw.add(0.55), absAcross))
          .mul(step(absAcross, uHw.sub(0.55)))
          .mul(inRunway);
        yellowMask = max(yellowMask, shBars);
      }
    }

    // Weathered aggregate paint wear
    const wearNoise = gnoise2Node(vec2(along, across).div(1.9)).mul(0.5).add(gnoise2Node(vec2(along, across).div(14.0)).mul(0.5));
    const paintWear = mix(0.68, 0.97, smoothstep(0.22, 0.72, wearNoise)).mul(mix(0.82, 1.04, detBlend.b));
    whiteMask = clamp(whiteMask.mul(paintWear), 0.0, 0.96);
    yellowMask = clamp(yellowMask.mul(paintWear), 0.0, 0.94);

    // Paint composited over asphalt
    let paintedCol: TslVal = mix(asphCol, vec3(0.68, 0.67, 0.63), whiteMask);
    paintedCol = mix(paintedCol, vec3(0.64, 0.41, 0.045), yellowMask);

    // Heavy anisotropic streaked touchdown-zone rubber + lineup exhaust OVER markings
    let rubberAmt: TslVal = float(0.0);
    if (rw.length >= 1000) {
      const tdzLong = smoothstep(95.0, 235.0, fromEnd).mul(float(1.0).sub(smoothstep(460.0, 920.0, fromEnd))).mul(inRunway);
      const latMain = clamp(
        exp(absAcross.sub(3.4).div(3.8).pow(2).negate())
          .add(exp(across.div(2.2).pow(2).negate()).mul(0.55))
          .add(exp(absAcross.sub(7.5).div(3.2).pow(2).negate()).mul(0.35)),
        0.0,
        1.15,
      );
      const sk1 = gnoise2Node(vec2(along.mul(0.015), across.mul(1.35)));
      const sk2 = gnoise2Node(vec2(along.mul(0.048), across.mul(4.10)));
      const sk3 = gnoise2Node(vec2(along.mul(0.11), across.mul(9.50)));
      const streaks = clamp(sk1.mul(0.50).add(sk2.mul(0.35)).add(sk3.mul(0.25)), 0.0, 1.0);
      rubberAmt = clamp(tdzLong.mul(latMain).mul(smoothstep(0.22, 0.78, streaks)).mul(1.18), 0.0, 0.92).mul(insideUsable);
      // Subtle full-length centerline gear track & takeoff lineup exhaust soot at both thresholds
      const centerTrack = exp(across.div(2.6).pow(2).negate()).mul(0.22).mul(smoothstep(0.30, 0.80, sk1)).mul(inRunway);
      const endBand = smoothstep(-28.0, 18.0, fromEnd).mul(float(1.0).sub(smoothstep(45.0, 110.0, fromEnd)));
      const lineupSoot = exp(across.div(5.5).pow(2).negate()).mul(endBand).mul(0.36);
      rubberAmt = clamp(max(rubberAmt, max(centerTrack, lineupSoot)), 0.0, 0.92);
    }

    const paintCover = max(whiteMask, yellowMask);
    const rubberCol = vec3(0.014, 0.014, 0.016);
    const dryCol = mix(paintedCol, rubberCol, rubberAmt.mul(mix(0.84, 0.66, paintCover)));

    // Crown-aware wheel-rut puddle drainage mask
    const crownBias = smoothstep(0.0, usableHw.mul(0.85), absAcross).mul(0.16);
    const rutBias = exp(absAcross.sub(4.2).div(2.6).pow(2).negate()).mul(0.24)
      .add(exp(absAcross.sub(11.0).div(3.0).pow(2).negate()).mul(0.12)).mul(inRunway);
    const basin = detMacro.a.mul(0.50)
      .add(detMeso.a.mul(0.28))
      .add(gnoise2Node(vec2(along.mul(0.032), across.mul(0.065))).mul(0.22))
      .add(crownBias).add(rutBias).add(coldJoint.mul(0.16));
    const rwPuddle = smoothstep(mix(float(0.92), float(0.42), rwWet), mix(float(1.02), float(0.64), rwWet), basin)
      .mul(smoothstep(0.08, 0.35, rwWet));

    // Porosity wetness darkening (porous bitumen darkens dramatically; acrylic paint less so)
    const porousDark = pow(dryCol.max(vec3(0.002)), vec3(float(1.0).add(rwWet.mul(0.48))))
      .mul(mix(1.0, 0.48, rwWet.mul(0.76).add(rwPuddle.mul(0.24))));
    const paintDark = dryCol.mul(mix(1.0, 0.80, rwWet));
    const rwBaseCol = mix(mix(dryCol, porousDark, rwWet.mul(0.90)), paintDark, paintCover.mul(float(1.0).sub(rubberAmt.mul(0.5))));
    mat.colorNode = rwBaseCol;

    // Dual-lobe dry/wet roughness (Toksvig-calibrated aggregate + smoother rubber & tar + mirror puddles)
    let dryRough: TslVal = mix(float(0.86).mul(mix(0.88, 1.08, detBlend.b)), float(0.60), rubberAmt);
    dryRough = mix(dryRough, float(0.68), paintCover);
    dryRough = mix(dryRough, float(0.32), tarSnake.mul(0.85));
    const wetRoughTarget = mix(float(0.28), float(0.11), max(rubberAmt, tarSnake));
    const rMid = mix(dryRough, wetRoughTarget, rwWet.mul(0.86));
    const rwSlope = detBlend.rg
      .mul(2.0)
      .sub(1.0)
      .mul(0.048)
      .add(detMacro.rg.mul(2.0).sub(1.0).mul(0.018))
      .mul(float(1.0).sub(rwPuddle.mul(0.94)));
    const rwToksvig = clamp(dot(rwSlope, rwSlope).mul(0.85), 0.0, 0.12).mul(float(1.0).sub(rwPuddle));
    const rwRoughClean = clamp(sqrt(rMid.mul(rMid).add(rwToksvig)), 0.04, 0.96);
    mat.roughnessNode = mix(rwRoughClean, float(0.035), rwPuddle);
    const clearcoatVal = clamp(rwPuddle.mul(0.92).add(rwWet.mul(0.14)), 0.0, 1.0);
    mat.clearcoatNode = clearcoatVal;
    mat.clearcoatRoughnessNode = mix(float(0.40), float(0.03), rwPuddle);
    mat.normalNode = transformNormalToView(normalize(normalWorldGeometry.add(vec3(rwSlope.x, 0.0, rwSlope.y))));

    const trueY = positionWorld.y.add(planetCurvatureDropNode(positionWorld.xz));
    const groundSun = wxGroundSunVisNode(vec2(vOcRel.x, vOcRel.z.negate()), trueY);
    const rwMicroFade = float(1.0).sub(smoothstep(20.0, 70.0, distXZ)).mul(smoothstep(0.02, 0.25, atmoUniforms.sunDir.y));
    const rwSunXZ = normalize(vec2(atmoUniforms.sunDir.x, atmoUniforms.sunDir.z).add(vec2(1e-5, 0.0)));
    const rwMicroSun = float(1.0).sub(smoothstep(0.012, 0.072, max(dot(rwSlope, rwSunXZ.negate()), 0.0)).mul(0.32).mul(rwMicroFade));
    mat.positionNode = applyPlanetCurvatureLocalNode(positionLocal);
    mat.receivedShadowNode = Fn(([s]: [TslVal]) => s.mul(mix(0.18, 1.0, groundSun.mul(rwMicroSun)))) as never;

    // Screen-space wet reflections + analytical shimmering runway edge/centerline/threshold light streaks
    const rwMirror = clamp(
      rwPuddle.mul(0.78).add(rwWet.mul(0.11)).add(rwWet.mul(rubberAmt).mul(0.10)),
      0.0,
      1.0,
    );
    const rwMirrorN = normalize(normalWorldGeometry.add(vec3(rwSlope.x.mul(0.35), 0.0, rwSlope.y.mul(0.35))));
    const rwRefl = wetGroundReflection(vOcRel, rwMirrorN, rwMirror).toVar();

    let lightStreaks: TslVal = vec3(0.0);
    if (runwayIsLit(spec)) {
      const rwOrigin = uniform(new Vector2(rw.x0, -rw.y0)) as unknown as TslVal;
      const rwDirXZ = uniform(new Vector2(rw.ux, -rw.uy)) as unknown as TslVal;
      const rwLeftXZ = uniform(new Vector2(-rw.uy, -rw.ux)) as unknown as TslVal;
      const camAlong = dot(cameraPosition.xz.sub(rwOrigin), rwDirXZ);
      const awayDir = along.greaterThanEqual(camAlong).select(float(1.0), float(-1.0));
      const vRay = normalize(vOcRel);
      const rRay = reflect(vRay, rwMirrorN);
      const nv = max(dot(rwMirrorN, vRay.negate()), 0.0);
      const fres = float(0.05).add(float(0.95).mul(pow(float(1.0).sub(nv), 5.0)));
      const specExp = mix(float(38.0), float(210.0), rwPuddle);
      const lowVisBoost = clamp(float(1.0).sub(atmoUniforms.skyLight.x).add(atmoUniforms.overcast.mul(0.65)).add(rwWet.mul(0.55)), 0.25, 1.0);
      const streakMask = rwWet.mul(fres).mul(lowVisBoost).mul(mix(0.32, 1.0, rwPuddle));
      const sBase = floor(along.div(60.0).add(0.5)).mul(60.0);

      const evalLightLobe = (dAlong: TslVal, dAcross: TslVal, hLight: number): TslVal => {
        const ahead = step(0.5, dAlong.mul(awayDir));
        const toL = vec3(
          rwDirXZ.x.mul(dAlong).add(rwLeftXZ.x.mul(dAcross)),
          float(hLight),
          rwDirXZ.y.mul(dAlong).add(rwLeftXZ.y.mul(dAcross)),
        );
        const d2 = dot(toL, toL);
        const lDir = toL.div(max(sqrt(d2), 0.5));
        const lobe = pow(max(dot(rRay, lDir), 0.0), specExp);
        return ahead.mul(lobe).div(float(1.0).add(max(d2, 18.0).mul(0.00042)));
      };

      let edgeSum: TslVal = float(0.0);
      for (const stepM of [0, 60, 120, 240, 480, 900]) {
        const la = clamp(sBase.add(awayDir.mul(stepM)), 0.0, rwLen);
        const dA = la.sub(along);
        edgeSum = edgeSum.add(evalLightLobe(dA, uHw.add(1.5).sub(across), 0.42));
        edgeSum = edgeSum.add(evalLightLobe(dA, uHw.add(1.5).negate().sub(across), 0.42));
      }
      lightStreaks = lightStreaks.add(vec3(1.0, 0.91, 0.72).mul(edgeSum.mul(2.1)));

      if (rw.length >= 1600) {
        const cBase = floor(along.div(30.0).add(0.5)).mul(30.0);
        let clSum: TslVal = float(0.0);
        for (const stepM of [0, 30, 90, 210]) {
          const ca = clamp(cBase.add(awayDir.mul(stepM)), 30.0, uRwLen.sub(30.0));
          clSum = clSum.add(evalLightLobe(ca.sub(along), across.negate(), 0.14));
        }
        lightStreaks = lightStreaks.add(vec3(0.95, 0.89, 0.74).mul(clSum.mul(1.5)));
      }
      // Bidirectional, discrete 3 m-spaced threshold reflections (green when approaching from outside that end, red toward far end)
      const barLap = floor(clamp(across, uHw.negate(), uHw).div(3.0).add(0.5)).mul(3.0);
      const barAcross = barLap.sub(across);
      const end0Glow = evalLightLobe(float(-1.0).sub(along), barAcross, 0.35);
      const end1Glow = evalLightLobe(uRwLen.add(1.0).sub(along), barAcross, 0.35);
      const end0Green = camAlong.lessThan(0.0).select(float(1.0), float(0.0));
      const end1Green = camAlong.greaterThan(rwLen).select(float(1.0), float(0.0));
      const greenSum = end0Glow.mul(end0Green).add(end1Glow.mul(end1Green));
      const redSum = end0Glow.mul(float(1.0).sub(end0Green)).add(end1Glow.mul(float(1.0).sub(end1Green)));
      lightStreaks = lightStreaks.add(vec3(0.22, 1.0, 0.42).mul(greenSum.mul(1.35)));
      lightStreaks = lightStreaks.add(vec3(1.0, 0.24, 0.18).mul(redSum.mul(1.35)));
      lightStreaks = min(lightStreaks.mul(streakMask), vec3(2.2));
    }

    const skyReflTint = mix(float(0.58), float(1.0), atmoUniforms.skyLight.x);
    mat.emissiveNode = rwRefl.xyz.mul(skyReflTint).add(lightStreaks);
    mat.specularIntensityNode = float(1.0).sub(rwRefl.w.mul(0.6));
  } else {
    // Gravel / grass loose strip: canvas texture out to the edge
    const texNode = texture(looseTex!);
    const detA = stochasticTileNode(detailTexNode, positionWorld.xz, 18.0, 53.0, vec4(0.5, 0.5, 0.80, 0.5));
    const looseTint = spec.surface === 'gravel' ? climateTslUniforms.gravelTint.mul(1.5).sub(0.5) : vec3(1, 1, 1);
    const looseCol = texNode.sample(uv()).rgb.mul(mix(0.90, 1.10, detA.b)).mul(looseTint);
    const porousWet = pow(looseCol.max(vec3(0.002)), vec3(float(1.0).add(rwWet.mul(0.25))))
      .mul(mix(1.0, 0.62, rwWet.mul(0.42)));
    const baseCol = mix(looseCol, porousWet, rwWet.mul(0.85));
    mat.colorNode = baseCol;
    const rMid = mix(float(0.92).mul(mix(0.86, 1.06, detA.b)), float(0.44), rwWet.mul(0.75));
    const slope = detA.rg.mul(2.0).sub(1.0).mul(0.10);
    mat.roughnessNode = clamp(rMid, 0.15, 0.96);
    mat.normalNode = transformNormalToView(normalize(normalWorldGeometry.add(vec3(slope.x, 0.0, slope.y))));
    const trueY = positionWorld.y.add(planetCurvatureDropNode(positionWorld.xz));
    const groundSun = wxGroundSunVisNode(vec2(vOcRel.x, vOcRel.z.negate()), trueY);
    mat.positionNode = applyPlanetCurvatureLocalNode(positionLocal);
    mat.receivedShadowNode = Fn(([s]: [TslVal]) => s.mul(mix(0.18, 1.0, groundSun))) as never;
  }

  const mesh = new Mesh(geom, mat);
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  mesh.renderOrder = 2 + order;
  const rim = pavingRim(mesh, rimIndex, pavingRimMaterial(mat, max(absAcross.sub(uHw), max(along.negate(), along.sub(uRwLen)).sub(over))));
  rim.renderOrder += 0.5 + order * 0.1;
  return [mesh, rim];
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
  // Flush inset runway centerline lights every 30 m on major paved runways
  if (rw.length >= 1600) {
    for (let along = 30; along <= rw.length - 30; along += 30) {
      const [x, y, z] = corner(along, 0);
      pts.push(x, y + 0.08, z);
      cols.push(edge.r * 0.88, edge.g * 0.86, edge.b * 0.78);
    }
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

/** Frangible galvanized ALSF-2 approach light stanchions/crossbars + 4-box PAPI housings on major paved runways. */
function addRunwayStructures(
  spec: RunwaySpec,
  world: World,
  grid: WorldGrid | null | undefined,
  order: number,
  group: Group,
): void {
  const rw = runwayFrame(spec);
  if (rw.length < 1200) return;
  const lx = -rw.uy;
  const ly = rw.ux;
  const hw = spec.widthM / 2;
  const lift = SURFACE_LIFT_M + order * 0.04;
  const yaw = Math.atan2(rw.uy, rw.ux);

  const steelMat = new MeshStandardNodeMaterial({ color: '#4d5258', roughness: 0.56, metalness: 0.65 });
  const papiMat = new MeshStandardNodeMaterial({ color: '#b58d1e', roughness: 0.62, metalness: 0.25 });
  const curvedPos = applyPlanetCurvatureLocalNode(positionLocal);
  steelMat.positionNode = curvedPos;
  papiMat.positionNode = curvedPos;

  const structs = new Group();
  const postGeo = new BoxGeometry(0.18, 1.25, 0.18);
  const barGeo = new BoxGeometry(0.22, 0.18, 7.6);
  const decisionBarGeo = new BoxGeometry(0.24, 0.22, 38.0);
  const papiBoxGeo = new BoxGeometry(1.15, 0.58, 0.92);

  // PAPI housing boxes 300 m past each threshold on left approach side
  for (const end of [0, 1]) {
    const along = end === 0 ? 300 : rw.length - 300;
    const sideSign = end === 0 ? 1 : -1;
    for (let k = 0; k < 4; k++) {
      const across = sideSign * (hw + 12 + k * 7.5);
      const x = rw.x0 + rw.ux * along + lx * across;
      const y = rw.y0 + rw.uy * along + ly * across;
      const gy = runwaySurfaceHeight(rw, along, x, y, world, grid, lift) - 0.1;
      const box = new Mesh(papiBoxGeo, papiMat);
      box.position.set(x, gy + 0.32, -y);
      box.rotation.y = yaw;
      structs.add(box);
    }
  }

  // ALSF-2 crossbar gantries + frangible posts on unpaved ground off each threshold (>= 1600 m)
  if (rw.length >= 1600) {
    const STATIONS = 16;
    for (const end of [0, 1]) {
      const dir = end === 0 ? -1 : 1;
      const baseAlong = end === 0 ? 0 : rw.length;
      for (let i = 0; i < STATIONS; i++) {
        const distOut = 600 - (i / (STATIONS - 1)) * 540;
        const along = baseAlong + dir * distOut;
        const gx = rw.x0 + rw.ux * along;
        const gy = rw.y0 + rw.uy * along;
        const groundY = world.groundHeight(gx, gy);
        if (groundY < 0.5 || world.surfaceAt(gx, gy).kind === 'asphalt') continue;

        const barH = groundY + 1.12;
        const isDecision = Math.abs(distOut - 300) < 20;
        const bar = new Mesh(isDecision ? decisionBarGeo : barGeo, steelMat);
        bar.position.set(gx, barH, -gy);
        bar.rotation.y = yaw;
        structs.add(bar);

        for (const pOff of (isDecision ? [-16, -6, 6, 16] : [-2.8, 2.8])) {
          const px = gx + lx * pOff;
          const py = gy + ly * pOff;
          const pGround = world.groundHeight(px, py);
          const post = new Mesh(postGeo, steelMat);
          post.position.set(px, pGround + 0.58, -py);
          post.rotation.y = yaw;
          structs.add(post);
        }

        if (distOut <= 240) {
          for (const side of [-1, 1]) {
            const sx = gx + lx * (side * hw * 0.58);
            const sy = gy + ly * (side * hw * 0.58);
            const sGround = world.groundHeight(sx, sy);
            const post = new Mesh(postGeo, steelMat);
            post.position.set(sx, sGround + 0.50, -sy);
            post.rotation.y = yaw;
            structs.add(post);
          }
        }
      }
    }
  }

  joinParts(structs);
  group.add(structs);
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
