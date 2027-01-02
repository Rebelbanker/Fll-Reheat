import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DataTexture,
  DoubleSide,
  DynamicDrawUsage,
  FrontSide,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  LinearFilter,
  LinearMipmapLinearFilter,
  RGBAFormat,
  RepeatWrapping,
  UnsignedByteType,
  Vector2,
  Vector3,
  Vector4,
} from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import {
  Discard,
  attribute,
  cameraPosition,
  clamp,
  distance,
  dot,
  float,
  Fn,
  max,
  mix,
  normalLocal,
  normalize,
  positionLocal,
  positionWorld,
  pow,
  sin,
  smoothstep,
  sqrt,
  texture,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
  vertexColor,
  viewportCoordinate,
} from 'three/tsl';
import type { FoliageTier } from '../mission/graphics';
import type { World } from '../sim';
import type { AirfieldSurfaceMask } from '../world/airfieldMask';
import { coverCluster, coverNoise, inferProceduralGroundClass, sampleLandByte } from '../world/groundCover';
import { GROUND, lcClass, lcCover, type LandCoverField } from '../world/landcover';
import type { LoadedWorld } from '../world/loadWorld';
import { meshHeightAt } from '../world/tileMesh';
import { ATLAS_UV, getFloraAtlas } from './floraAtlas';
import { travelDirection } from './oceanSpectrum';
import { atmoUniforms, planetCurvatureDropNode } from './tsl/atmosphereNodes';
import { coverageAlpha, coverageCutoffThreshold, gnoise2Node, ignNode, type TslVal } from './tsl/noiseNodes';
import { wxCloudShadowTintNode, wxGroundSunVisNode, wxTslUniforms } from './tsl/weatherNodes';
import { swayStrength } from './treeMaterial';
import { offsetUnits } from './depthDir';

// Terrain-conforming Layered Shell Texturing (Fur/Turf Shells) for Icelandic grass, moss, and heath,
// paired with sparse 3D Arctic lupine wildflower accents for low-and-fast (600-900 KIAS) TSR-2 sorties.
//
// Design invariants:
//   - Single fixed pooled shell InstancedMesh (`MAX_SHELLS = 18`) allocated ONCE; `setTier()` adjusts
//     `shellMesh.count` and uniforms with zero mesh disposal/recreation -> zero WebGPU shader recompiles.
//   - Non-uniform radial 73x73 terrain skirt grid (`~1.6 m` vertex spacing near camera, velocity-led along
//     flight vector, adaptive snap step) conformal to streamed DEM triangles or standalone terrain.
//   - Dual-scale procedural 512x512 seamless DataTexture (`2.2 m` fine blades + `7.8 m` rotated Icelandic
//     þúfur tussocks) with contrast preservation over distance so turf stays dense and volumetric.
//   - Exact `airfieldMask` pavement exclusion (`heightFactor = 0`), smooth dissolve onto concrete/asphalt
//     shoulders, short 13-14 cm mown airfield verges, wind gust waves, and TSR-2 jet-blast wake ripple.

export interface GrassProfile {
  tier: Exclude<FoliageTier, 'off'>;
  shellCount: number;
  shellRadiusM: number;
  maxTurfHeightM: number;
  flowerHalfCells: number;
  flowerCellM: number;
  flowerPerCell: number;
}

export const GRASS_PROFILES: Record<Exclude<FoliageTier, 'off'>, GrassProfile> = {
  low: {
    tier: 'low',
    shellCount: 6,
    shellRadiusM: 70,
    maxTurfHeightM: 0.24,
    flowerHalfCells: 3,
    flowerCellM: 40,
    flowerPerCell: 10,
  },
  medium: {
    tier: 'medium',
    shellCount: 10,
    shellRadiusM: 88,
    maxTurfHeightM: 0.26,
    flowerHalfCells: 4,
    flowerCellM: 44,
    flowerPerCell: 14,
  },
  high: {
    tier: 'high',
    shellCount: 14,
    shellRadiusM: 105,
    maxTurfHeightM: 0.28,
    flowerHalfCells: 5,
    flowerCellM: 48,
    flowerPerCell: 20,
  },
  ultra: {
    tier: 'ultra',
    shellCount: 18,
    shellRadiusM: 120,
    maxTurfHeightM: 0.30,
    flowerHalfCells: 6,
    flowerCellM: 52,
    flowerPerCell: 26,
  },
};

export const GRASS_MAX_AGL_M = 1200;
const MAX_SHELLS = 18;
const GRID_N = 73; // 73x73 = 5,329 vertices, 72x72x2 = 10,368 tris per shell
const GRID_HALF = (GRID_N - 1) >> 1;
const GRID_VERTS = GRID_N * GRID_N;
const FINE_TILE_M = 2.2;
const MESO_TILE_M = 7.8;
const MESO_ANGLE = 0.645771823; // 37 deg rotation breaks axial alignment
const MESO_COS = Math.cos(MESO_ANGLE);
const MESO_SIN = Math.sin(MESO_ANGLE);

const GRID_U = new Float32Array(GRID_N);
for (let k = 0; k < GRID_N; k++) {
  const u = (k - GRID_HALF) / GRID_HALF;
  GRID_U[k] = Math.sign(u) * (0.22 * Math.abs(u) + 0.78 * u * u);
}

export interface GrassUpdateInput {
  camera: { x: number; y: number; z: number };
  aircraftPos?: { x: number; y: number; z: number };
  /** Horizontal aircraft velocity (east m/s, north m/s) in sim world axes. */
  aircraftVel?: { vx: number; vy: number };
  /** Normalised afterburner / thrust output (0..1.5) driving jet-blast wake flatten & ripple. */
  thrust01?: number;
  windFromDeg: number;
  windMs: number;
  clockS: number;
  maxCellsPerFrame?: number;
}

export interface GrassStats {
  tier: FoliageTier;
  active: boolean;
  shellCount: number;
  gridVerts: number;
  flowerDrawn: number;
}

interface CellSample {
  lu: number;
  lv: number;
  yaw: number;
  sw: number;
  sh: number;
  tintVar: number;
}

function hashU(n: number): number {
  let h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function hash2i(a: number, b: number, seed: number): number {
  let h = (Math.imul(a, 374761393) ^ Math.imul(b, 668265263) ^ Math.imul(seed, 2147483647)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function modPos(x: number, period = 1): number {
  const r = x % period;
  return r < 0 ? r + period : r;
}

function periodicSmoothNoise(u: number, v: number, period: number, seed: number): number {
  const x = modPos(u, 1) * period;
  const y = modPos(v, 1) * period;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const ix0 = ((x0 % period) + period) % period;
  const ix1 = (ix0 + 1) % period;
  const iy0 = ((y0 % period) + period) % period;
  const iy1 = (iy0 + 1) % period;
  const a = hash2i(ix0, iy0, seed);
  const b = hash2i(ix1, iy0, seed);
  const c = hash2i(ix0, iy1, seed);
  const d = hash2i(ix1, iy1, seed);
  return (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy;
}

function periodicWorley(u: number, v: number, cells: number, seed: number): number {
  const x = modPos(u, 1) * cells;
  const y = modPos(v, 1) * cells;
  const cx = Math.floor(x);
  const cy = Math.floor(y);
  let best2 = 4;
  for (let dy = -1; dy <= 1; dy++) {
    const gy = cy + dy;
    const wy = ((gy % cells) + cells) % cells;
    for (let dx = -1; dx <= 1; dx++) {
      const gx = cx + dx;
      const wx = ((gx % cells) + cells) % cells;
      const px = gx + 0.14 + 0.72 * hash2i(wx, wy, seed);
      const py = gy + 0.14 + 0.72 * hash2i(wx, wy, seed + 29);
      const ex = px - x;
      const ey = py - y;
      const d2 = ex * ex + ey * ey;
      if (d2 < best2) best2 = d2;
    }
  }
  return Math.min(Math.sqrt(best2) / 0.78, 1);
}

let cachedTurfTex: DataTexture | null = null;

/**
 * Generates and caches a seamless 512x512 RGBA procedural turf shell DataTexture:
 *   R: Fine blade heightfield (40x40 periodic elliptical blades + mossy thatch under-mat)
 *   G: Meso Icelandic frost-heave tussock / moss cushion envelope
 *   B: Coherent per-blade & patch color variation (fresh olive-green vs warm dry sedge straw)
 *   A: Micro-crevice / blade-core ambient occlusion
 */
export function getTurfShellTexture(): DataTexture {
  if (cachedTurfTex) return cachedTurfTex;

  const size = 512;
  const data = new Uint8Array(size * size * 4);
  const bladeGrid = 48;

  // Precompute deterministic jittered blade properties per periodic grid cell
  const bladeCount = bladeGrid * bladeGrid;
  const bJx = new Float32Array(bladeCount);
  const bJy = new Float32Array(bladeCount);
  const bCos = new Float32Array(bladeCount);
  const bSin = new Float32Array(bladeCount);
  const bAspect = new Float32Array(bladeCount);
  const bRad = new Float32Array(bladeCount);
  const bHMax = new Float32Array(bladeCount);
  const bTint = new Float32Array(bladeCount);

  for (let cy = 0; cy < bladeGrid; cy++) {
    for (let cx = 0; cx < bladeGrid; cx++) {
      const idx = cy * bladeGrid + cx;
      const r0 = hash2i(cx, cy, 101);
      const r1 = hash2i(cx, cy, 211);
      const r2 = hash2i(cx, cy, 307);
      const r3 = hash2i(cx, cy, 401);
      const r4 = hash2i(cx, cy, 503);
      const r5 = hash2i(cx, cy, 607);
      bJx[idx] = 0.14 + 0.72 * r0;
      bJy[idx] = 0.14 + 0.72 * r1;
      const theta = r2 * Math.PI;
      bCos[idx] = Math.cos(theta);
      bSin[idx] = Math.sin(theta);
      bAspect[idx] = 1.45 + 0.95 * r3; // slender elliptical grass cross-section
      bRad[idx] = 0.85 + 0.35 * r4;
      // ~22% taller wispy tips reaching 0.88..1.00, dense mid blades 0.42..0.86
      bHMax[idx] = r5 > 0.78 ? 0.86 + 0.14 * hash2i(cx, cy, 709) : 0.42 + 0.44 * r5;
      bTint[idx] = hash2i(cx, cy, 823);
    }
  }

  for (let py = 0; py < size; py++) {
    const v = py / size;
    const gyCoord = v * bladeGrid;
    const cy0 = Math.floor(gyCoord);
    for (let px = 0; px < size; px++) {
      const u = px / size;
      const gxCoord = u * bladeGrid;
      const cx0 = Math.floor(gxCoord);

      let bestBladeH = 0;
      let winTint = 0.5;
      let coreWeight = 0;

      for (let oy = -1; oy <= 1; oy++) {
        const cy = cy0 + oy;
        const wy = ((cy % bladeGrid) + bladeGrid) % bladeGrid;
        for (let ox = -1; ox <= 1; ox++) {
          const cx = cx0 + ox;
          const wx = ((cx % bladeGrid) + bladeGrid) % bladeGrid;
          const idx = wy * bladeGrid + wx;
          const dx = gxCoord - (cx + bJx[idx]!);
          const dy = gyCoord - (cy + bJy[idx]!);
          const cs = bCos[idx]!;
          const sn = bSin[idx]!;
          const rad = bRad[idx]!;
          const lx = (dx * cs + dy * sn) / rad;
          const ly = ((-dx * sn + dy * cs) / rad) * bAspect[idx]!;
          const d = Math.hypot(lx, ly);
          if (d < 1.0) {
            const profile = Math.pow(1 - d, 1.15);
            const h = bHMax[idx]! * profile;
            if (h > bestBladeH) {
              bestBladeH = h;
              winTint = bTint[idx]!;
              coreWeight = 1 - d;
            }
          }
        }
      }

      // No solid thatch floor: gaps drop to 0 so underlying terrain shows naturally through tuft roots
      const fineHeight = Math.min(1, bestBladeH);

      // Meso Icelandic hummock & moss cushion envelope
      const wCoarse = 1 - periodicWorley(u, v, 7, 1031);
      const wMid = 1 - periodicWorley(u + 0.11, v - 0.17, 13, 1093);
      const tussockFbm =
        periodicSmoothNoise(u, v, 6, 1151) * 0.52 +
        periodicSmoothNoise(u - 0.19, v + 0.29, 12, 1217) * 0.48;
      const tussockH = Math.min(1, Math.max(0.36, 0.34 + 0.38 * wCoarse + 0.18 * wMid + 0.14 * tussockFbm));

      // Blend winning blade seed with broad patch variation so distant fields also look organic
      const tintOut = Math.min(1, Math.max(0, winTint * 0.68 + tussockFbm * 0.32));

      // Micro-crevice AO: brighter inside blade/tussock cores, deeper inside root crevices
      const ao = Math.min(1, Math.max(0.48, 0.54 + 0.32 * coreWeight + 0.18 * (tussockH - 0.35)));

      const k = (py * size + px) * 4;
      data[k] = Math.round(fineHeight * 255);
      data[k + 1] = Math.round(tussockH * 255);
      data[k + 2] = Math.round(tintOut * 255);
      data[k + 3] = Math.round(ao * 255);
    }
  }

  const tex = new DataTexture(data, size, size, RGBAFormat, UnsignedByteType);
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.magFilter = LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  cachedTurfTex = tex;
  return tex;
}

function buildPattern(count: number, seed: number): CellSample[] {
  const out: CellSample[] = new Array(count);
  for (let i = 0; i < count; i++) {
    out[i] = {
      lu: 0.04 + 0.92 * hashU(i * 197 + seed),
      lv: 0.04 + 0.92 * hashU(i * 313 + seed + 17),
      yaw: hashU(i * 521 + seed + 41) * Math.PI * 2,
      sw: 0.78 + 0.48 * hashU(i * 733 + seed + 71),
      sh: 0.72 + 0.56 * hashU(i * 887 + seed + 97),
      tintVar: hashU(i * 991 + seed + 131),
    };
  }
  return out;
}

/** 2-crossed alpha-tested UV quads mapped onto the Lupine & Crowberry Heather quadrant of floraAtlas. */
function buildWildflowerGeometry(): BufferGeometry {
  const { u0, v0, u1, v1 } = ATLAS_UV.flower;
  const pos: number[] = [];
  const nrm: number[] = [];
  const uvArr: number[] = [];
  const col: number[] = [];

  for (let q = 0; q < 2; q++) {
    const a = q * (Math.PI * 0.5) + 0.35;
    const hw = 0.44;
    const dx = Math.cos(a) * hw;
    const dz = Math.sin(a) * hw;
    pos.push(
      -dx, -0.04, -dz, dx, -0.04, dz, dx, 1.0, dz,
      -dx, -0.04, -dz, dx, 1.0, dz, -dx, 1.0, -dz,
    );
    for (let v = 0; v < 6; v++) nrm.push(0, 1, 0);
    uvArr.push(u0, v0, u1, v0, u1, v1, u0, v0, u1, v1, u0, v1);
    col.push(
      0.58, 0.58, 0.56, 0.0,
      0.58, 0.58, 0.56, 0.0,
      1.05, 1.05, 1.05, 1.0,
      0.58, 0.58, 0.56, 0.0,
      1.05, 1.05, 1.05, 1.0,
      1.05, 1.05, 1.05, 1.0,
    );
  }

  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(nrm), 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(uvArr), 2));
  g.setAttribute('color', new BufferAttribute(new Float32Array(col), 4));
  g.computeBoundingSphere();
  return g;
}

const PAL_MOWN = [new Color('#3f432c'), new Color('#4d5036')] as const;
const PAL_SEDGE = [new Color('#41422a'), new Color('#564d33')] as const;
const PAL_MOSS = [new Color('#3b3d28'), new Color('#4c4832')] as const;
const PAL_HEATH = [new Color('#453f2b'), new Color('#594b34')] as const;
const PAL_WET = [new Color('#363f2a'), new Color('#464c34')] as const;
const PAL_BARE = [new Color('#3a392e'), new Color('#494538')] as const;
const PAL_FLOWER = [new Color('#ded7f2'), new Color('#faf3ff')] as const;

interface ShellRig {
  mesh: InstancedMesh;
  geo: BufferGeometry;
  mat: MeshStandardNodeMaterial;
  posAttr: BufferAttribute;
  nrmAttr: BufferAttribute;
  colAttr: BufferAttribute;
  maskAttr: BufferAttribute;
  heights: Float32Array;
  uShellParams: ReturnType<typeof uniform<Vector4>>;
  uAltScale: ReturnType<typeof uniform<Vector4>>;
  uMeshOrigin: ReturnType<typeof uniform<Vector2>>;
  uTilePhase: ReturnType<typeof uniform<Vector4>>;
  uSway: ReturnType<typeof uniform<Vector4>>;
  uWakePos: ReturnType<typeof uniform<Vector4>>;
  uWakeDir: ReturnType<typeof uniform<Vector4>>;
}

interface FlowerRingState {
  mesh: InstancedMesh;
  geo: BufferGeometry;
  mat: MeshStandardNodeMaterial;
  dataAttr: InstancedBufferAttribute;
  side: number;
  halfCells: number;
  cellM: number;
  perCell: number;
  pattern: CellSample[];
  slotCx: Int32Array;
  slotCy: Int32Array;
  uFade: ReturnType<typeof uniform<Vector3>>;
  uSway: ReturnType<typeof uniform<Vector4>>;
  uWakePos: ReturnType<typeof uniform<Vector4>>;
  uWakeDir: ReturnType<typeof uniform<Vector4>>;
  originX: number;
  originY: number;
  fadeStartM: number;
  fadeEndM: number;
}

function absClamp(v: TslVal, limit: number) {
  return clamp(v, float(-limit), float(limit));
}

function lengthXZ(v: TslVal) {
  return sqrt(max(dot(v, v), float(0.0001)));
}

function buildShellGridGeometry(): {
  geo: BufferGeometry;
  posAttr: BufferAttribute;
  nrmAttr: BufferAttribute;
  colAttr: BufferAttribute;
  maskAttr: BufferAttribute;
  shellAttr: InstancedBufferAttribute;
} {
  const posArr = new Float32Array(GRID_VERTS * 3);
  const nrmArr = new Float32Array(GRID_VERTS * 3);
  const colArr = new Float32Array(GRID_VERTS * 3);
  const maskArr = new Float32Array(GRID_VERTS * 2);

  for (let i = 0; i < GRID_VERTS; i++) {
    nrmArr[i * 3 + 1] = 1;
  }

  const cells = GRID_N - 1;
  const indices = new Uint16Array(cells * cells * 6);
  let ptr = 0;
  for (let j = 0; j < cells; j++) {
    const row0 = j * GRID_N;
    const row1 = (j + 1) * GRID_N;
    for (let i = 0; i < cells; i++) {
      const v00 = row0 + i;
      const v10 = row0 + i + 1;
      const v01 = row1 + i;
      const v11 = row1 + i + 1;
      // +X = East, -Z = North (+wy). Winding (v00, v10, v11) and (v00, v11, v01) faces +Y upward (CCW).
      indices[ptr++] = v00;
      indices[ptr++] = v10;
      indices[ptr++] = v11;
      indices[ptr++] = v00;
      indices[ptr++] = v11;
      indices[ptr++] = v01;
    }
  }

  const shellIdxArr = new Float32Array(MAX_SHELLS);
  for (let i = 0; i < MAX_SHELLS; i++) shellIdxArr[i] = i;

  const posAttr = new BufferAttribute(posArr, 3);
  posAttr.setUsage(DynamicDrawUsage);
  const nrmAttr = new BufferAttribute(nrmArr, 3);
  nrmAttr.setUsage(DynamicDrawUsage);
  const colAttr = new BufferAttribute(colArr, 3);
  colAttr.setUsage(DynamicDrawUsage);
  const maskAttr = new BufferAttribute(maskArr, 2);
  maskAttr.setUsage(DynamicDrawUsage);
  const shellAttr = new InstancedBufferAttribute(shellIdxArr, 1);

  const geo = new BufferGeometry();
  geo.setAttribute('position', posAttr);
  geo.setAttribute('normal', nrmAttr);
  geo.setAttribute('aTurfColor', colAttr);
  geo.setAttribute('aTurfMask', maskAttr);
  geo.setAttribute('aShellIdx', shellAttr);
  geo.setIndex(new BufferAttribute(indices, 1));
  geo.computeBoundingSphere();

  return { geo, posAttr, nrmAttr, colAttr, maskAttr, shellAttr };
}

function makeShellMaterial(prof: GrassProfile): {
  mat: MeshStandardNodeMaterial;
  uShellParams: ReturnType<typeof uniform<Vector4>>;
  uAltScale: ReturnType<typeof uniform<Vector4>>;
  uMeshOrigin: ReturnType<typeof uniform<Vector2>>;
  uTilePhase: ReturnType<typeof uniform<Vector4>>;
  uSway: ReturnType<typeof uniform<Vector4>>;
  uWakePos: ReturnType<typeof uniform<Vector4>>;
  uWakeDir: ReturnType<typeof uniform<Vector4>>;
} {
  const uShellParams = uniform(
    new Vector4(prof.shellCount, prof.maxTurfHeightM, prof.shellRadiusM * 0.16, prof.shellRadiusM * 0.90),
  );
  const uAltScale = uniform(new Vector4(1.0, 1.0 / prof.shellCount, 0.0, 0.0));
  const uMeshOrigin = uniform(new Vector2(0, 0));
  const uTilePhase = uniform(new Vector4(0, 0, 0, 0));
  const uSway = uniform(new Vector4(0, 1, 0, 0));
  const uWakePos = uniform(new Vector4(0, -9999, 0, 0));
  const uWakeDir = uniform(new Vector4(0, -1, 0, 38));

  const mat = new MeshStandardNodeMaterial({
    roughness: 0.88,
    metalness: 0.0,
    side: FrontSide,
    envMapIntensity: 0.42,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: offsetUnits(-1),
  });

  const aTurfColor = attribute('aTurfColor', 'vec3');
  const aTurfMask = attribute('aTurfMask', 'vec2'); // x: heightFactor (0..1), y: mossMix (0..1)
  const aShellIdx = attribute('aShellIdx', 'float');

  const vTurfCol = aTurfColor.toVarying('vTurfCol');
  const vTurfMask = aTurfMask.toVarying('vTurfMask');
  const vShellFrac = aShellIdx.add(0.5).div(max(uShellParams.x, float(1.0))).toVarying('vTurfShell');
  const vLocalXZ = positionLocal.xz.toVarying('vTurfLocalXZ');

  mat.positionNode = Fn(() => {
    const worldXZ = positionLocal.xz.add(uMeshOrigin).toVar();
    const shellFrac = aShellIdx.add(0.5).div(max(uShellParams.x, float(1.0))).toVar();
    const shellCurve = pow(shellFrac, float(1.06)).toVar();
    const camDist = distance(worldXZ, cameraPosition.xz).toVar();
    const distFade = float(1.0).sub(smoothstep(uShellParams.z, uShellParams.w.add(4.0), camDist)).mul(uAltScale.x).toVar();
    const hFac = aTurfMask.x.mul(distFade).toVar();

    // Vertical flattening under aircraft jet blast / low pass wake
    const toTuft = worldXZ.sub(uWakePos.xz).toVar();
    const wakeDist = max(lengthXZ(toTuft), float(0.25)).toVar();
    const wakeFalloff = float(1.0).sub(smoothstep(4.0, uWakeDir.w, wakeDist)).mul(uWakePos.w).mul(distFade).toVar();
    const flatten = float(1.0).sub(wakeFalloff.mul(0.62).mul(shellFrac)).toVar();

    const baseLift = float(0.015).mul(smoothstep(0.01, 0.08, hFac));
    const lift = baseLift.add(uShellParams.y.mul(shellCurve).mul(hFac).mul(flatten)).toVar();
    return positionLocal.add(normalLocal.mul(lift));
  })();

  const turfTex = getTurfShellTexture();
  const sOcRel = positionWorld.sub(cameraPosition);
  const sTrueY = positionWorld.y.add(planetCurvatureDropNode(positionWorld.xz));
  const cloudVis = wxGroundSunVisNode(vec2(sOcRel.x, sOcRel.z.negate()), sTrueY).toVar();
  mat.receivedShadowNode = Fn(([s]: [TslVal]) => s.mul(mix(0.18, 1.0, cloudVis))) as never;

  mat.colorNode = Fn(() => {
    const worldXZ = vLocalXZ.add(uMeshOrigin).toVar();
    const camDist = distance(worldXZ, cameraPosition.xz).toVar();

    // Live wind gust wave & TSR-2 jet blast advect UVs horizontally without moving tarmac borders
    const t = uSway.w;
    const sw = uSway.z;
    const gustWave = float(0.45)
      .add(sin(t.mul(2.1).sub(dot(worldXZ, uSway.xy).mul(0.06))).mul(0.35))
      .add(sin(t.mul(4.5).add(worldXZ.x.mul(0.27)).add(worldXZ.y.mul(0.33))).mul(0.20))
      .toVar();
    const edgePre = vTurfMask.x.mul(uAltScale.x);
    const shell2 = vShellFrac.mul(vShellFrac).mul(edgePre).toVar();
    const windMove = sw.mul(0.26).mul(gustWave).mul(shell2).toVar();

    const toTuft = worldXZ.sub(uWakePos.xz).toVar();
    const wakeDist = max(lengthXZ(toTuft), float(0.25)).toVar();
    const wakeFalloff = float(1.0).sub(smoothstep(4.0, uWakeDir.w, wakeDist)).mul(uWakePos.w).mul(uAltScale.x).toVar();
    const outDir = toTuft.div(wakeDist).toVar();
    const blastDir = normalize(outDir.mul(0.65).add(uWakeDir.xy.mul(0.85)).add(vec2(0.0001, 0.0))).toVar();
    const wakePush = wakeFalloff.mul(0.55).mul(vShellFrac).mul(edgePre).mul(float(0.75).add(sin(t.mul(24.0).sub(wakeDist.mul(0.9))).mul(0.25))).toVar();

    const dispXZ = vec2(
      uSway.x.mul(windMove).add(blastDir.x.mul(wakePush)),
      uSway.y.mul(windMove).add(blastDir.y.mul(wakePush)),
    ).toVar();

    // Precision-safe world-locked UVs from local vertex XZ + float64-wrapped origin phase
    const fineLocal = vLocalXZ.sub(dispXZ).div(FINE_TILE_M);
    const fineUv = uTilePhase.xy.add(fineLocal).toVar();

    const mesoSrc = vLocalXZ.sub(dispXZ.mul(0.55));
    const mesoRot = vec2(
      mesoSrc.x.mul(MESO_COS).sub(mesoSrc.y.mul(MESO_SIN)),
      mesoSrc.x.mul(MESO_SIN).add(mesoSrc.y.mul(MESO_COS)),
    ).div(MESO_TILE_M);
    const mesoUv = uTilePhase.zw.add(mesoRot).toVar();

    // Sample textures BEFORE Discard() to preserve WGSL uniform control flow for derivatives
    const fineS = texture(turfTex, fineUv).toVar();
    const mesoS = texture(turfTex, mesoUv).toVar();

    // Multi-scale organic noise-warped outer dissolve avoids any circular ring halo around aircraft
    const orgNoise = gnoise2Node(worldXZ.div(16.0)).toVar();
    const noisyDist = camDist.add(orgNoise.sub(0.5).mul(32.0)).add(mesoS.g.sub(0.5).mul(18.0)).toVar();
    const distFade = pow(clamp(float(1.0).sub(smoothstep(uShellParams.z, uShellParams.w, noisyDist)).mul(uAltScale.x), 0.0, 1.0), 0.85).toVar();

    const farMix = smoothstep(18.0, 95.0, camDist).toVar();
    const sharpFine = clamp(fineS.r.sub(0.5).mul(mix(1.0, 1.85, farMix)).add(0.5), 0.0, 1.0).toVar();
    const tussockH = mix(
      sharpFine.mul(mix(0.76, 1.14, mesoS.g)),
      mesoS.g.mul(0.88).add(sharpFine.mul(0.24)),
      farMix.mul(0.55),
    ).toVar();
    const biomeH = mix(tussockH, clamp(tussockH.mul(0.62).add(fineS.g.mul(0.48)), 0.0, 1.0), vTurfMask.y).toVar();

    const edgeDissolve = smoothstep(0.02, 0.14, vTurfMask.x).mul(distFade).toVar();
    const effH = biomeH.mul(edgeDissolve).toVar();
    const jitter = ignNode(viewportCoordinate.xy).sub(0.5).mul(uAltScale.y.mul(0.42)).toVar();
    const thresh = clamp(vShellFrac.mul(0.80).add(0.20).add(jitter), float(0.22), float(0.995)).toVar();

    Discard(vTurfMask.x.lessThan(0.02).or(distFade.lessThan(0.01)).or(effH.lessThan(thresh)));

    const rgb = vTurfCol.toVar();
    const bladeTint = mix(vec3(0.84, 0.92, 0.78), vec3(1.16, 1.10, 0.84), fineS.b);
    const patchTint = mix(vec3(0.90, 0.94, 0.88), vec3(1.10, 1.06, 0.92), mesoS.b);
    rgb.mulAssign(bladeTint.mul(patchTint));

    // Root-to-tip ambient occlusion + crevice AO + subtle wind-wave sheen calibrated seamlessly to underlying terrain
    const rootTipAo = mix(0.42, 0.98, pow(vShellFrac, 0.95)).toVar();
    const crevAo = mix(0.76, 1.06, fineS.a).toVar();
    rgb.mulAssign(rootTipAo.mul(crevAo));

    // Traveling gust wave catches sunlit upper turf tips
    const waveSheen = float(1.0).add(gustWave.sub(0.5).mul(0.14).mul(clamp(sw, 0.0, 1.0)).mul(vShellFrac).mul(cloudVis));
    rgb.mulAssign(waveSheen);

    // Backlit forward-scattering sunlight translucency through upper grass tips
    const toCamXZ = normalize(vec3(cameraPosition.x.sub(positionWorld.x), 0.15, cameraPosition.z.sub(positionWorld.z))).toVar();
    const backLight = pow(clamp(dot(toCamXZ.negate(), atmoUniforms.sunDir), 0.0, 1.0), 3.0).toVar();
    const sunVis = clamp(wxTslUniforms.light.y, 0.0, 1.0).toVar();
    const sss = vec3(0.42, 0.48, 0.14).mul(backLight).mul(vShellFrac).mul(sunVis).mul(cloudVis).mul(0.22);
    rgb.addAssign(sss);

    // Cool sky tint in cloud shadows, rain wetness darkening & overcast ambient response
    rgb.mulAssign(wxCloudShadowTintNode(cloudVis));
    const wet = clamp(wxTslUniforms.light.w, 0.0, 1.0);
    rgb.mulAssign(mix(1.0, 0.78, wet.mul(0.48)));
    rgb.mulAssign(mix(0.78, 1.0, sunVis));
    return vec4(rgb, 1.0);
  })();

  return { mat, uShellParams, uAltScale, uMeshOrigin, uTilePhase, uSway, uWakePos, uWakeDir };
}

function makeFlowerMaterial(fadeStartM: number, fadeEndM: number): {
  mat: MeshStandardNodeMaterial;
  uFade: ReturnType<typeof uniform<Vector3>>;
  uSway: ReturnType<typeof uniform<Vector4>>;
  uWakePos: ReturnType<typeof uniform<Vector4>>;
  uWakeDir: ReturnType<typeof uniform<Vector4>>;
} {
  const uFade = uniform(new Vector3(fadeStartM, fadeEndM, 1.0));
  const uSway = uniform(new Vector4(0, 1, 0, 0));
  const uWakePos = uniform(new Vector4(0, -9999, 0, 0));
  const uWakeDir = uniform(new Vector4(0, -1, 0, 34));

  const mat = new MeshStandardNodeMaterial({
    roughness: 0.80,
    metalness: 0.0,
    side: DoubleSide,
    envMapIntensity: 0.45,
  });

  const aGrassData = attribute('aGrassData', 'vec4'); // worldX, worldY(north), heightM, biomeMix
  const aColorAttr = attribute('color', 'vec4');
  const vCol = vertexColor();
  const vTip = aColorAttr.a.toVarying('vFlwTip');
  const vAtlasUv = uv().toVarying('vFlwUv');
  const instOrgXZ = vec2(aGrassData.x, aGrassData.y.negate());

  mat.positionNode = Fn(() => {
    const p = positionLocal.toVar();
    const tip = aColorAttr.a.toVar();
    const fadeDist = distance(instOrgXZ, cameraPosition.xz).toVar();
    const distFade = float(1.0).sub(smoothstep(uFade.x, uFade.y, fadeDist)).mul(uFade.z).toVar();
    p.mulAssign(distFade);

    const t = uSway.w;
    const sw = uSway.z;
    const gustWave = float(0.45)
      .add(sin(t.mul(2.15).sub(dot(instOrgXZ, uSway.xy).mul(0.055))).mul(0.35))
      .add(sin(t.mul(4.6).add(instOrgXZ.x.mul(0.29)).add(instOrgXZ.y.mul(0.37))).mul(0.20))
      .toVar();
    const bend = tip.mul(tip).mul(distFade).toVar();
    const windMove = sw.mul(0.32).mul(gustWave).mul(aGrassData.z).mul(bend).toVar();

    p.x.addAssign(uSway.x.mul(windMove));
    p.z.addAssign(uSway.y.mul(windMove));
    p.y.subAssign(absClamp(windMove, 0.20).mul(0.20));

    const wakeAmp = uWakePos.w.toVar();
    const toTuft = instOrgXZ.sub(uWakePos.xz).toVar();
    const wakeDist = max(lengthXZ(toTuft), float(0.25)).toVar();
    const wakeFalloff = float(1.0).sub(smoothstep(4.0, uWakeDir.w, wakeDist)).mul(wakeAmp).mul(distFade).toVar();
    const outDir = toTuft.div(wakeDist).toVar();
    const blastDir = normalize(outDir.mul(0.65).add(uWakeDir.xy.mul(0.85)).add(vec2(0.0001, 0.0))).toVar();
    const wakePush = wakeFalloff.mul(0.75).mul(tip).mul(float(0.75).add(sin(t.mul(24.0).sub(wakeDist.mul(0.9))).mul(0.25))).toVar();
    p.x.addAssign(blastDir.x.mul(wakePush));
    p.z.addAssign(blastDir.y.mul(wakePush));
    p.y.mulAssign(float(1.0).sub(wakeFalloff.mul(0.58).mul(tip)));
    return p;
  })();

  const atlas = getFloraAtlas();
  const fOcRel = positionWorld.sub(cameraPosition);
  const fTrueY = positionWorld.y.add(planetCurvatureDropNode(positionWorld.xz));
  const cloudVis = wxGroundSunVisNode(vec2(fOcRel.x, fOcRel.z.negate()), fTrueY).toVar();
  mat.receivedShadowNode = Fn(([s]: [TslVal]) => s.mul(mix(0.18, 1.0, cloudVis))) as never;

  mat.colorNode = Fn(() => {
    const texCol = texture(atlas.colorTex, vAtlasUv).toVar();
    const flowerCover = coverageAlpha(texCol.a, 0.42).toVar();
    Discard(flowerCover.lessThan(coverageCutoffThreshold(viewportCoordinate.xy)));
    const rgb = vCol.rgb.mul(texCol.rgb).mul(wxCloudShadowTintNode(cloudVis)).toVar();

    const toCamXZ = normalize(vec3(cameraPosition.x.sub(positionWorld.x), 0.15, cameraPosition.z.sub(positionWorld.z))).toVar();
    const backLight = pow(clamp(dot(toCamXZ.negate(), atmoUniforms.sunDir), 0.0, 1.0), 3.0).toVar();
    const sunVis = clamp(wxTslUniforms.light.y, 0.0, 1.0).toVar();
    const sss = vec3(0.42, 0.48, 0.14).mul(backLight).mul(vTip).mul(sunVis).mul(cloudVis).mul(0.55);
    rgb.addAssign(sss);

    const wet = clamp(wxTslUniforms.light.w, 0.0, 1.0);
    rgb.mulAssign(mix(1.12, 1.24, vTip));
    rgb.mulAssign(mix(1.0, 0.78, wet.mul(0.48)));
    rgb.mulAssign(mix(0.78, 1.0, sunVis));
    return vec4(rgb, flowerCover);
  })();
  mat.alphaToCoverage = true;

  return { mat, uFade, uSway, uWakePos, uWakeDir };
}

export class GrassCarpet {
  readonly group = new Group();
  private tier: FoliageTier;
  private shellRig: ShellRig;
  private flower: FlowerRingState | null = null;
  private lastStats: GrassStats;
  private lastSnapX = Number.NaN;
  private lastSnapY = Number.NaN;
  private lastBuildRadiusM = 0;
  private tmpCol = new Color();
  private tmpMown = new Color();

  constructor(
    private data: LoadedWorld | null,
    private sim: World,
    private fields: Map<number, LandCoverField> | null,
    private airfieldMask: AirfieldSurfaceMask,
    initialTier: FoliageTier = 'medium',
  ) {
    this.tier = initialTier;
    const initProf = GRASS_PROFILES[initialTier === 'off' ? 'low' : initialTier];
    this.shellRig = this.createShellRig(initProf);
    this.applyShellTier(initialTier);
    this.lastStats = {
      tier: initialTier,
      active: false,
      shellCount: initialTier === 'off' ? 0 : initProf.shellCount,
      gridVerts: initialTier === 'off' ? 0 : GRID_VERTS,
      flowerDrawn: 0,
    };
    if (initialTier !== 'off') {
      this.buildFlowerRing(initialTier);
    }
  }

  getTier(): FoliageTier {
    return this.tier;
  }

  /**
   * Hot-swap foliage tier without recreating or disposing the pooled shell `InstancedMesh`
   * (prevents `three@0.180.0` per-object UUID shader recompiles on live tier switching).
   */
  setTier(tier: FoliageTier): void {
    if (this.tier === tier) return;
    this.tier = tier;
    this.lastSnapX = Number.NaN;
    this.lastSnapY = Number.NaN;
    this.applyShellTier(tier);
    this.disposeFlowerRing();
    if (tier !== 'off') {
      this.buildFlowerRing(tier);
    } else {
      this.lastStats = { tier, active: false, shellCount: 0, gridVerts: 0, flowerDrawn: 0 };
    }
  }

  private createShellRig(prof: GrassProfile): ShellRig {
    const { geo, posAttr, nrmAttr, colAttr, maskAttr } = buildShellGridGeometry();
    const { mat, uShellParams, uAltScale, uMeshOrigin, uTilePhase, uSway, uWakePos, uWakeDir } = makeShellMaterial(prof);
    const mesh = new InstancedMesh(geo, mat, MAX_SHELLS);

    const mArr = mesh.instanceMatrix.array as Float32Array;
    for (let i = 0; i < MAX_SHELLS; i++) {
      const o = i * 16;
      mArr[o] = 1;
      mArr[o + 5] = 1;
      mArr[o + 10] = 1;
      mArr[o + 15] = 1;
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.count = prof.shellCount;
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    mesh.frustumCulled = false;
    this.group.add(mesh);

    return {
      mesh,
      geo,
      mat,
      posAttr,
      nrmAttr,
      colAttr,
      maskAttr,
      heights: new Float32Array(GRID_VERTS),
      uShellParams,
      uAltScale,
      uMeshOrigin,
      uTilePhase,
      uSway,
      uWakePos,
      uWakeDir,
    };
  }

  private applyShellTier(tier: FoliageTier): void {
    if (tier === 'off') {
      this.group.visible = false;
      this.shellRig.mesh.visible = false;
      this.shellRig.mesh.count = 0;
      return;
    }
    this.group.visible = true;
    const prof = GRASS_PROFILES[tier];
    this.shellRig.mesh.visible = true;
    this.shellRig.mesh.count = prof.shellCount;
    this.shellRig.uShellParams.value.set(
      prof.shellCount,
      prof.maxTurfHeightM,
      prof.shellRadiusM * 0.20,
      prof.shellRadiusM * 0.96,
    );
    this.shellRig.uAltScale.value.set(1.0, 1.0 / prof.shellCount, 0.0, 0.0);
  }

  private disposeFlowerRing(): void {
    if (!this.flower) return;
    this.group.remove(this.flower.mesh);
    this.flower.geo.dispose();
    this.flower.mat.dispose();
    this.flower.mesh.dispose();
    this.flower = null;
  }

  private buildFlowerRing(tier: Exclude<FoliageTier, 'off'>): void {
    const prof = GRASS_PROFILES[tier];
    const geo = buildWildflowerGeometry();
    const halfCells = prof.flowerHalfCells;
    const cellM = prof.flowerCellM;
    const perCell = prof.flowerPerCell;
    const flowerR = halfCells * cellM;
    const fadeStartM = flowerR * 0.68;
    const fadeEndM = flowerR * 0.96;

    const side = halfCells * 2 + 1;
    const cap = side * side * perCell;
    const { mat, uFade, uSway, uWakePos, uWakeDir } = makeFlowerMaterial(fadeStartM, fadeEndM);
    const mesh = new InstancedMesh(geo, mat, cap);
    mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    mesh.instanceColor.setUsage(DynamicDrawUsage);

    const dataArr = new Float32Array(cap * 4);
    const dataAttr = new InstancedBufferAttribute(dataArr, 4);
    dataAttr.setUsage(DynamicDrawUsage);
    geo.setAttribute('aGrassData', dataAttr);

    const mArr = mesh.instanceMatrix.array as Float32Array;
    for (let i = 0; i < cap; i++) {
      mArr[i * 16 + 15] = 1;
    }
    mesh.count = cap;
    mesh.frustumCulled = false;
    this.group.add(mesh);

    const slotCx = new Int32Array(side * side);
    const slotCy = new Int32Array(side * side);
    slotCx.fill(0x7fffffff);
    slotCy.fill(0x7fffffff);

    this.flower = {
      mesh,
      geo,
      mat,
      dataAttr,
      side,
      halfCells,
      cellM,
      perCell,
      pattern: buildPattern(perCell, 433),
      slotCx,
      slotCy,
      uFade,
      uSway,
      uWakePos,
      uWakeDir,
      originX: Number.NaN,
      originY: Number.NaN,
      fadeStartM,
      fadeEndM,
    };
  }

  private sampleHeight(x: number, y: number): number {
    if (!this.data) return this.sim.groundHeight(x, y);
    return meshHeightAt(this.data.grid, (px, py) => this.sim.groundHeight(px, py), x, y);
  }

  private rebuildShellGrid(snapX: number, snapY: number, radiusM: number): void {
    const rig = this.shellRig;
    const heights = rig.heights;
    const posArr = rig.posAttr.array as Float32Array;
    const nrmArr = rig.nrmAttr.array as Float32Array;
    const colArr = rig.colAttr.array as Float32Array;
    const maskArr = rig.maskAttr.array as Float32Array;

    // Pass 1: Sample terrain heights & local XZ offsets relative to snapped world origin
    for (let j = 0; j < GRID_N; j++) {
      const wy = snapY + GRID_U[j]! * radiusM;
      const lz = snapY - wy;
      const row = j * GRID_N;
      for (let i = 0; i < GRID_N; i++) {
        const wx = snapX + GRID_U[i]! * radiusM;
        const lx = wx - snapX;
        const h = this.sampleHeight(wx, wy);
        const vIdx = row + i;
        heights[vIdx] = h;
        const pOff = vIdx * 3;
        posArr[pOff] = lx;
        posArr[pOff + 1] = h;
        posArr[pOff + 2] = lz;
      }
    }

    // Pass 2: Compute terrain normals from central differences + per-vertex biome & airfield mask
    const fGrid = this.data?.grid ?? null;
    const fMap = this.fields;
    const tmp = this.tmpCol;

    for (let j = 0; j < GRID_N; j++) {
      const jm = j > 0 ? j - 1 : 0;
      const jp = j < GRID_N - 1 ? j + 1 : GRID_N - 1;
      const wy = snapY + GRID_U[j]! * radiusM;
      const dySpan = Math.max(0.5, (GRID_U[jp]! - GRID_U[jm]!) * radiusM);
      const row = j * GRID_N;
      const rowM = jm * GRID_N;
      const rowP = jp * GRID_N;

      for (let i = 0; i < GRID_N; i++) {
        const im = i > 0 ? i - 1 : 0;
        const ip = i < GRID_N - 1 ? i + 1 : GRID_N - 1;
        const wx = snapX + GRID_U[i]! * radiusM;
        const dxSpan = Math.max(0.5, (GRID_U[ip]! - GRID_U[im]!) * radiusM);
        const vIdx = row + i;

        const dhdx = (heights[row + ip]! - heights[row + im]!) / dxSpan;
        const dhdy = (heights[rowP + i]! - heights[rowM + i]!) / dySpan;
        const slope = Math.hypot(dhdx, dhdy);
        const invLen = 1 / Math.hypot(dhdx, 1, dhdy);
        const nOff = vIdx * 3;
        nrmArr[nOff] = -dhdx * invLen;
        nrmArr[nOff + 1] = invLen;
        nrmArr[nOff + 2] = dhdy * invLen;

        const h = heights[vIdx]!;
        const mOff = vIdx * 2;
        const zoneInfo = this.airfieldMask.sampleZone(wx, wy);

        if (zoneInfo.distToPavedM <= 0.5 || h <= 1.35 || slope > 0.50) {
          colArr[nOff] = 0.08;
          colArr[nOff + 1] = 0.09;
          colArr[nOff + 2] = 0.06;
          maskArr[mOff] = 0;
          maskArr[mOff + 1] = 0;
          continue;
        }

        const rawByte = fGrid && fMap ? sampleLandByte(wx, wy, fGrid, fMap) : 0;
        const rawCls = lcClass(rawByte);
        const canopy = lcCover(rawByte);
        const cls = rawCls !== GROUND.none ? rawCls : inferProceduralGroundClass(wx, wy, h, slope);

        if (cls === GROUND.water || cls === GROUND.snow) {
          colArr[nOff] = 0.08;
          colArr[nOff + 1] = 0.09;
          colArr[nOff + 2] = 0.06;
          maskArr[mOff] = 0;
          maskArr[mOff + 1] = 0;
          continue;
        }
        if (cls === GROUND.built) {
          // Soft low lawn patches in urban yards instead of hard 20 m blocky cutouts
          const lawnMask = clampTint(coverCluster(wx, wy, 311) * 0.6 + coverNoise(wx, wy, 24, 631) * 0.4);
          colArr[nOff] = 0.24;
          colArr[nOff + 1] = 0.26;
          colArr[nOff + 2] = 0.17;
          maskArr[mOff] = 0.26 * lawnMask;
          maskArr[mOff + 1] = 0.15;
          continue;
        }

        const snowNoise = coverNoise(wx, wy, 1400, 509);
        const snowElev = h + (snowNoise - 0.5) * 240;
        if (snowElev > 620) {
          colArr[nOff] = 0.25;
          colArr[nOff + 1] = 0.26;
          colArr[nOff + 2] = 0.27;
          maskArr[mOff] = 0;
          maskArr[mOff + 1] = 0;
          continue;
        }

        const fineNoise = coverNoise(wx, wy, 24, 631);
        const clump = clampTint(coverCluster(wx, wy, 617) * 0.72 + fineNoise * 0.28);
        const tintV = coverNoise(wx, wy, 48, 757);
        const edgeRamp = clampTint((zoneInfo.distToPavedM - 0.5) / 2.7);
        const noisyDistPaved = zoneInfo.distToPavedM + (fineNoise - 0.5) * 18;
        const vergeBlend = noisyDistPaved >= 66
          ? 1.0
          : clampTint((noisyDistPaved - 10) / 56);
        const slopeFade = clampTint(1 - (slope - 0.28) / 0.22);
        const shoreFade = clampTint((h - 1.35) / 1.4);
        const snowFade = clampTint((620 - snowElev) / 65);
        const envFade = edgeRamp * slopeFade * shoreFade * snowFade;

        let heightFactor = 0.8;
        let mossMix = 0.15;

        if (cls === GROUND.bare) {
          heightFactor = 0.22 * clump;
          mossMix = 0.70;
          tmp.copy(PAL_BARE[0]).lerp(PAL_BARE[1], tintV);
        } else if (cls === GROUND.moss) {
          heightFactor = 0.48 + 0.24 * clump;
          mossMix = 0.85;
          tmp.copy(PAL_MOSS[0]).lerp(PAL_MOSS[1], clampTint(clump * 0.65 + tintV * 0.35));
        } else if (cls === GROUND.wetland) {
          heightFactor = 0.80 + 0.20 * clump;
          mossMix = 0.22;
          tmp.copy(PAL_WET[0]).lerp(PAL_WET[1], tintV);
        } else if (cls === GROUND.shrub) {
          heightFactor = 0.74 + 0.20 * clump;
          mossMix = 0.45;
          tmp.copy(PAL_HEATH[0]).lerp(PAL_HEATH[1], tintV);
        } else if (cls === GROUND.forest) {
          heightFactor = (canopy >= 4 ? 0.45 : 0.62) + 0.12 * clump;
          mossMix = 0.65;
          tmp.copy(PAL_MOSS[0]).lerp(PAL_SEDGE[0], tintV);
        } else {
          // Meadow / grassland / field
          heightFactor = (cls === GROUND.field ? 0.72 : 0.74) + 0.22 * clump;
          mossMix = 0.15;
          tmp.copy(PAL_SEDGE[0]).lerp(PAL_SEDGE[1], clampTint(clump * 0.55 + tintV * 0.45));
        }

        if (vergeBlend < 1.0) {
          // Short 13-14 cm organic manicured turf beside runways, aprons & HAS dispersals
          const mownH = 0.34 + 0.14 * fineNoise;
          heightFactor = mownH + (heightFactor - mownH) * vergeBlend;
          mossMix = 0.08 + (mossMix - 0.08) * vergeBlend;
          this.tmpMown.copy(PAL_MOWN[0]).lerp(PAL_MOWN[1], tintV);
          tmp.copy(this.tmpMown).lerp(tmp, vergeBlend);
        }

        colArr[nOff] = tmp.r;
        colArr[nOff + 1] = tmp.g;
        colArr[nOff + 2] = tmp.b;
        maskArr[mOff] = heightFactor * envFade;
        maskArr[mOff + 1] = mossMix;
      }
    }

    rig.posAttr.needsUpdate = true;
    rig.nrmAttr.needsUpdate = true;
    rig.colAttr.needsUpdate = true;
    rig.maskAttr.needsUpdate = true;
    rig.mesh.position.set(snapX, 0, -snapY);
    rig.uMeshOrigin.value.set(snapX, -snapY);

    // Double-precision world phase offsets keep 512x512 shell UVs locked 0-300 km+ from origin
    const threeZ = -snapY;
    const fineU = modPos(snapX / FINE_TILE_M, 1);
    const fineV = modPos(threeZ / FINE_TILE_M, 1);
    const mesoU = modPos((MESO_COS * snapX - MESO_SIN * threeZ) / MESO_TILE_M, 1);
    const mesoV = modPos((MESO_SIN * snapX + MESO_COS * threeZ) / MESO_TILE_M, 1);
    rig.uTilePhase.value.set(fineU, fineV, mesoU, mesoV);
  }

  private fillFlowerCell(ring: FlowerRingState, cx: number, cy: number, slot: number): void {
    const cellM = ring.cellM;
    const x0 = cx * cellM;
    const y0 = cy * cellM;
    const baseIdx = slot * ring.perCell;
    const mArr = ring.mesh.instanceMatrix.array as Float32Array;
    const cArr = ring.mesh.instanceColor!.array as Float32Array;
    const dArr = ring.dataAttr.array as Float32Array;
    const SLOPE_D = 6;
    const tmp = this.tmpCol;
    const fGrid = this.data?.grid ?? null;
    const fMap = this.fields;

    const hideSlot = (mo: number, instIdx: number) => {
      mArr[mo] = 0; mArr[mo + 2] = 0; mArr[mo + 5] = 0; mArr[mo + 8] = 0; mArr[mo + 10] = 0;
      mArr[mo + 13] = -9999;
      dArr[instIdx * 4 + 2] = 0;
    };

    for (let i = 0; i < ring.perCell; i++) {
      const s = ring.pattern[i]!;
      const wx = x0 + s.lu * cellM;
      const wy = y0 + s.lv * cellM;
      const instIdx = baseIdx + i;
      const mo = instIdx * 16;

      const zoneInfo = this.airfieldMask.sampleZone(wx, wy);
      if (zoneInfo.zone !== 'wild') {
        hideSlot(mo, instIdx);
        continue;
      }

      const h = this.sampleHeight(wx, wy);
      if (h <= 1.45) {
        hideSlot(mo, instIdx);
        continue;
      }

      const hx = (this.sampleHeight(wx + SLOPE_D, wy) - this.sampleHeight(wx - SLOPE_D, wy)) / (2 * SLOPE_D);
      const hy = (this.sampleHeight(wx, wy + SLOPE_D) - this.sampleHeight(wx, wy - SLOPE_D)) / (2 * SLOPE_D);
      const slope = Math.hypot(hx, hy);
      if (slope > 0.45) {
        hideSlot(mo, instIdx);
        continue;
      }

      const rawByte = fGrid && fMap ? sampleLandByte(wx, wy, fGrid, fMap) : 0;
      const rawCls = lcClass(rawByte);
      const canopy = lcCover(rawByte);
      const cls = rawCls !== GROUND.none ? rawCls : inferProceduralGroundClass(wx, wy, h, slope);

      if (cls === GROUND.water || cls === GROUND.built || cls === GROUND.snow) {
        hideSlot(mo, instIdx);
        continue;
      }

      const snowNoise = coverNoise(wx, wy, 1400, 509);
      if (h + (snowNoise - 0.5) * 240 > 620) {
        hideSlot(mo, instIdx);
        continue;
      }

      const vergeBlend = zoneInfo.distToPavedM >= 68
        ? 1.0
        : Math.max(0, Math.min(1, (zoneInfo.distToPavedM - 20) / 48));
      const flwPatch = coverCluster(wx, wy, 941);
      let keepProb =
        cls === GROUND.shrub ? 0.72
          : cls === GROUND.grass || cls === GROUND.wetland ? 0.44
            : cls === GROUND.moss ? 0.24
              : cls === GROUND.field ? 0.16
                : 0.0;
      keepProb *= Math.max(0, (flwPatch - 0.34) * 1.9) * (canopy >= 4 ? 0.18 : 1.0) * vergeBlend;
      const roll = hash2i(cx * 31 + i, cy * 17 + i, 919);
      if (roll > keepProb) {
        hideSlot(mo, instIdx);
        continue;
      }

      tmp.copy(PAL_FLOWER[0]).lerp(PAL_FLOWER[1], s.tintVar);
      const w = (0.62 + 0.36 * s.sw) * s.sw;
      const ht = 0.36 * s.sh * (0.65 + 0.35 * s.sh);
      const cs = Math.cos(s.yaw);
      const sn = Math.sin(s.yaw);

      mArr[mo] = cs * w; mArr[mo + 1] = 0; mArr[mo + 2] = -sn * w; mArr[mo + 3] = 0;
      mArr[mo + 4] = 0; mArr[mo + 5] = ht; mArr[mo + 6] = 0; mArr[mo + 7] = 0;
      mArr[mo + 8] = sn * w; mArr[mo + 9] = 0; mArr[mo + 10] = cs * w; mArr[mo + 11] = 0;
      mArr[mo + 12] = wx - ring.originX;
      mArr[mo + 13] = h - 0.03;
      mArr[mo + 14] = -wy + ring.originY;
      mArr[mo + 15] = 1;

      const co = instIdx * 3;
      cArr[co] = tmp.r;
      cArr[co + 1] = tmp.g;
      cArr[co + 2] = tmp.b;

      const dIdx = instIdx * 4;
      dArr[dIdx] = wx;
      dArr[dIdx + 1] = wy;
      dArr[dIdx + 2] = ht;
      dArr[dIdx + 3] = flwPatch;
    }
  }

  private updateFlowerRing(ring: FlowerRingState, centerX: number, centerY: number, budgetCells: number): number {
    let forceDirty = false;
    if (!Number.isFinite(ring.originX) || Math.abs(centerX - ring.originX) > 10000 || Math.abs(centerY - ring.originY) > 10000) {
      ring.originX = Math.round(centerX / 10000) * 10000;
      ring.originY = Math.round(centerY / 10000) * 10000;
      ring.mesh.position.set(ring.originX, 0, -ring.originY);
      ring.slotCx.fill(0x7fffffff);
      ring.slotCy.fill(0x7fffffff);
      forceDirty = true;
    }

    const cxc = Math.floor(centerX / ring.cellM);
    const cyc = Math.floor(centerY / ring.cellM);
    const side = ring.side;
    const hr = ring.halfCells;
    let built = 0;
    let changed = false;

    for (let dy = -hr; dy <= hr; dy++) {
      const cy = cyc + dy;
      const sy = ((cy % side) + side) % side;
      for (let dx = -hr; dx <= hr; dx++) {
        const cx = cxc + dx;
        const sx = ((cx % side) + side) % side;
        const slot = sy * side + sx;
        if (!forceDirty && ring.slotCx[slot] === cx && ring.slotCy[slot] === cy) continue;
        if (built >= budgetCells) continue;
        ring.slotCx[slot] = cx;
        ring.slotCy[slot] = cy;
        this.fillFlowerCell(ring, cx, cy, slot);
        built++;
        changed = true;
      }
    }

    if (changed) {
      ring.mesh.instanceMatrix.needsUpdate = true;
      ring.mesh.instanceColor!.needsUpdate = true;
      ring.dataAttr.needsUpdate = true;
    }

    return side * side * ring.perCell;
  }

  /** Pre-fill the turf shell grid and wildflower cells around `(x, y)` before the first rendered frame. */
  prime(x: number, y: number): void {
    if (this.tier === 'off') return;
    const gH = this.sampleHeight(x, y);
    this.update({
      camera: { x, y: gH + 12, z: -y },
      aircraftPos: { x, y: gH + 2.5, z: -y },
      windFromDeg: 240,
      windMs: 9,
      clockS: 0,
      maxCellsPerFrame: 10000,
    });
  }

  /** Stream terrain-conforming shell carpet & lupine accents ahead of low-and-fast flight. */
  update(input: GrassUpdateInput): void {
    if (this.tier === 'off' || !this.flower) {
      this.group.visible = false;
      this.lastStats = { tier: this.tier, active: false, shellCount: 0, gridVerts: 0, flowerDrawn: 0 };
      return;
    }

    const prof = GRASS_PROFILES[this.tier];
    const camX = input.camera.x;
    const camY = -input.camera.z;
    const groundAtCam = this.sampleHeight(camX, camY);
    const camAgl = input.camera.y - groundAtCam;

    if (camAgl > GRASS_MAX_AGL_M) {
      this.group.visible = false;
      this.lastStats = { tier: this.tier, active: false, shellCount: 0, gridVerts: 0, flowerDrawn: 0 };
      return;
    }
    this.group.visible = true;

    const vx = input.aircraftVel?.vx ?? 0;
    const vy = input.aircraftVel?.vy ?? 0;
    const speedMs = Math.hypot(vx, vy);
    const acX = input.aircraftPos?.x ?? camX;
    const acNorth = -(input.aircraftPos?.z ?? input.camera.z);
    const acAgl = (input.aircraftPos?.y ?? input.camera.y) - this.sampleHeight(acX, acNorth);

    // Velocity lead keeps shells ahead of 600-900 KIAS low-level sweeps
    const rawLeadX = vx * 0.32;
    const rawLeadY = vy * 0.32;
    const leadLen = Math.hypot(rawLeadX, rawLeadY);
    const maxLead = prof.shellRadiusM * 0.38;
    const leadScale = leadLen > maxLead && leadLen > 1 ? maxLead / leadLen : 1;
    const targetX = camX + rawLeadX * leadScale;
    const targetY = camY + rawLeadY * leadScale;

    // Strict close-ground & low-speed gate: 3D shell tufts enhance parked ramp/taxi/initial roll
    // and fade cleanly out above 44 m AGL or 95 m/s so high-speed low-level passes show zero ring halo.
    const altShellFade = 1 - Math.min(1, Math.max(0, (camAgl - 16) / 28));
    const speedShellFade = 1 - Math.min(1, Math.max(0, (speedMs - 55) / 40));
    const shellVis = altShellFade * speedShellFade;
    const activeShells = shellVis > 0.01 ? Math.max(4, Math.round(prof.shellCount * (0.65 + 0.35 * shellVis))) : 0;

    // Adaptive snap step: stationary / taxi does 0 rebuilds per frame; fast roll updates cleanly
    const snapStepM = speedMs > 60 ? 6 : 2.5;
    const snapX = Math.round(targetX / snapStepM) * snapStepM;
    const snapY = Math.round(targetY / snapStepM) * snapStepM;

    if (
      activeShells > 0 &&
      (snapX !== this.lastSnapX || snapY !== this.lastSnapY || prof.shellRadiusM !== this.lastBuildRadiusM)
    ) {
      this.rebuildShellGrid(snapX, snapY, prof.shellRadiusM);
      this.lastSnapX = snapX;
      this.lastSnapY = snapY;
      this.lastBuildRadiusM = prof.shellRadiusM;
    }

    const dir = travelDirection(input.windFromDeg);
    const str = swayStrength(input.windMs);
    const thrust = Math.min(1.5, Math.max(0, input.thrust01 ?? 0));
    const jetProx = 1 - Math.min(1, Math.max(0, (acAgl - 12) / 36));
    const wakeStrength = Math.min(1, (0.25 + thrust * 0.75) * jetProx);
    const spdSafe = speedMs > 1 ? speedMs : 1;
    const exhaustDx = speedMs > 1 ? -vx / spdSafe : 0;
    const exhaustDz = speedMs > 1 ? vy / spdSafe : 1;

    const rig = this.shellRig;
    rig.mesh.visible = activeShells > 0;
    rig.mesh.count = activeShells;
    if (activeShells > 0) {
      rig.uShellParams.value.set(
        activeShells,
        prof.maxTurfHeightM,
        prof.shellRadiusM * 0.40,
        prof.shellRadiusM * 0.84,
      );
      rig.uAltScale.value.set(shellVis, 1.0 / activeShells, 0.0, 0.0);
      rig.uSway.value.set(dir[0], dir[1], str, input.clockS);
      rig.uWakePos.value.set(acX, input.aircraftPos?.y ?? 0, -acNorth, wakeStrength);
      rig.uWakeDir.value.set(exhaustDx, exhaustDz, 0, 38);
    }

    const globalAltFade = 1 - Math.min(1, Math.max(0, (camAgl - (GRASS_MAX_AGL_M - 320)) / 320));
    const flowerLeadX = camX + rawLeadX * Math.min(1, (prof.flowerHalfCells * prof.flowerCellM * 0.5) / Math.max(1, leadLen));
    const flowerLeadY = camY + rawLeadY * Math.min(1, (prof.flowerHalfCells * prof.flowerCellM * 0.5) / Math.max(1, leadLen));
    this.flower.uFade.value.set(this.flower.fadeStartM, this.flower.fadeEndM, globalAltFade);
    this.flower.uSway.value.set(dir[0], dir[1], str, input.clockS);
    this.flower.uWakePos.value.set(acX, input.aircraftPos?.y ?? 0, -acNorth, wakeStrength);
    this.flower.uWakeDir.value.set(exhaustDx, exhaustDz, 0, 34);
    const flowerDrawn = this.updateFlowerRing(this.flower, flowerLeadX, flowerLeadY, input.maxCellsPerFrame ?? 24);

    this.lastStats = {
      tier: this.tier,
      active: true,
      shellCount: activeShells,
      gridVerts: activeShells > 0 ? GRID_VERTS : 0,
      flowerDrawn,
    };
  }

  stats(): GrassStats {
    return this.lastStats;
  }

  dispose(): void {
    this.group.remove(this.shellRig.mesh);
    this.shellRig.geo.dispose();
    this.shellRig.mat.dispose();
    this.shellRig.mesh.dispose();
    this.disposeFlowerRing();
  }
}

function clampTint(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
