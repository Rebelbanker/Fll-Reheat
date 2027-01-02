import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  FrontSide,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Vector3,
  type Texture,
} from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import {
  Discard,
  abs,
  attribute,
  cameraViewMatrix,
  cos,
  dFdx,
  dFdy,
  fract,
  cameraPosition,
  clamp,
  length,
  dot,
  float,
  Fn,
  int,
  normalGeometry,
  normalWorldGeometry,
  step,
  max,
  mix,
  normalize,
  positionGeometry,
  positionLocal,
  positionWorld,
  pow,
  sin,
  smoothstep,
  texture,
  uniform,
  uv,
  varyingProperty,
  vec2,
  vec3,
  vec4,
  vertexColor,
  viewportCoordinate,
} from 'three/tsl';
import type { World } from '../sim';
import type { AirfieldSurfaceMask } from '../world/airfieldMask';
import {
  COVER_PATCH_M,
  NEAR_PATCH_M,
  COVER_STRIDE,
  generateGroundCoverPatch,
  generateNearCoverPatch,
  sampleLandByte,
  type CoverExclusion,
  type CoverPatchInput,
} from '../world/groundCover';
import type { LandCoverField } from '../world/landcover';
import type { LoadedWorld } from '../world/loadWorld';
import { SCENERY_PROFILES, type SceneryProfile } from '../world/scenery';
import { meshHeightAt } from '../world/tileMesh';
import { ATLAS_UV, getFloraAtlas } from './floraAtlas';
import { GroundShade, SHADE_FLOATS } from './groundShade';
import { MATERIAL_LAYERS, MATERIAL_SLOT_COUNT, placeholderMaterialArray } from './materialArray';
import { travelDirection } from './oceanSpectrum';
import { ROCK_SHAPES, buildRockShape, shapeRandom } from './rockShapes';
import { isBatchInViewSector, quantizeHeadingSector } from '../world/frustumCull';
import { applyPlanetCurvatureInstancedNode, atmoUniforms, planetCurvatureDropNode } from './tsl/atmosphereNodes';
import { climateTslUniforms } from './tsl/climateNodes';
import { coverageAlpha, coverageCutoffThreshold, ignNode, texArrayGrad, type TslVal } from './tsl/noiseNodes';
import { wxCloudShadowTintNode, wxGroundSunVisNode, wxTslUniforms } from './tsl/weatherNodes';
import { newTreeSway, swayStrength } from './treeMaterial';
import type { WeatherUniforms } from './weatherUniforms';

// GPU-instanced procedural 3D ground cover across Iceland:
// streams 800 m patches around the aircraft populated with volcanic basalt boulders,
// mossy lava hummocks ("hraun"), sub-arctic dwarf birch/willow scrub, and arctic heather tussocks.

// Close to the aircraft (Medium and High) a second set of small patches adds loose stones and grass tufts.

/** Rocks come in three shapes (block, slab, lava block); each shape and each plant is one instanced draw. */
const KIND = { block: 0, mound: 1, scrub: 2, tussock: 3, slab: 4, lava: 5, stone: 6, tuft: 7 } as const;
/** How far each kind stands in the ground. */
const SINK_M: Record<number, number> = { 0: 0.12, 1: 0.12, 2: 0.12, 3: 0.12, 4: 0.12, 5: 0.12, 6: 0.02, 7: 0.02 };
/** How dark the shadow of each kind is; bushes let light through. */
const SHADE_STRENGTH: Record<number, number> = { 0: 1, 1: 1, 2: 0.5, 4: 1, 5: 1, 6: 1 };
type CoverKind = (typeof KIND)[keyof typeof KIND];
const WIDE_KINDS: readonly CoverKind[] = [KIND.block, KIND.mound, KIND.scrub, KIND.tussock, KIND.slab, KIND.lava];
/** Metres one repeat of the rock photo covers, and how strongly its bumps tilt the light. */
const ROCK_PHOTO_M = 2.6;
const ROCK_BUMP = 0.9;
const NEAR_KINDS: readonly CoverKind[] = [KIND.stone, KIND.tuft];
/** Rock photo layers of the ground materials. */
const PHOTO = { rock: MATERIAL_LAYERS.indexOf('basalt'), ledge: MATERIAL_LAYERS.indexOf('cliff'), moss: MATERIAL_LAYERS.indexOf('moss-lava') };

/** The ground's own photo materials, so a rock is made of the same stone as the ground it stands on. */
export interface CoverMaterials {
  texture: Texture;
  on: boolean;
}

interface CoverKindData {
  kind: CoverKind;
  count: number;
  /** Local matrices whose `[12..14]` hold world `(wx, h - 0.12, -wy)`. */
  matrices: Float32Array;
  colors: Float32Array;
  snow: Float32Array;
  coverH: Float32Array;
  /** The shadow each one throws (groundShade.ts), or null for kinds too small to matter. */
  shade: Float32Array | null;
}

interface CoverPool {
  kind: CoverKind;
  mesh: InstancedMesh;
  geo: BufferGeometry;
  baseGeo: BufferGeometry;
  mat: MeshStandardNodeMaterial;
  tris: number;
  cap: number;
  snowAttr: InstancedBufferAttribute;
  coverHAttr: InstancedBufferAttribute;
}

/** One set of patches of one size, streamed around the aircraft. */
interface CoverRing {
  patchM: number;
  rangeM: number;
  kinds: readonly CoverKind[];
  patches: Map<string, CoverPatch>;
  /** Beyond this many metres a patch is drawn with the simple shapes; 0 = there are none. */
  simpleM: number;
  /** The shadows of this ring's rocks and bushes; none on Low. */
  shade: GroundShade | null;
  fill: (px: number, py: number) => Array<CoverKindData | null>;
}

interface CoverPatch {
  px: number;
  py: number;
  kinds: Array<CoverKindData | null>;
  visible: boolean;
  empty: boolean;
  /** Far enough for the simple shapes. */
  far: boolean;
  /** Near enough for heather and for shadows, which end before the rocks do. */
  close: boolean;
}

export interface GroundCoverStats {
  patches: number;
  drawn: number;
  instances: number;
  triangles: number;
}

/** From here on rocks and bushes are a few pixels tall and drawn with a quarter of the triangles (m). */
const SIMPLE_M = 240;
/** The same for dead grass, whose blades are thinner than a pixel much sooner (m). */
const SIMPLE_TUFT_M = 110;

/** Deterministic PRNG for building procedural prop geometries once at startup. */
function geomHash(n: number): number {
  let h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Merge several non-indexed BufferGeometries that share `position`, `normal`, `color` (RGBA), and `uv`. */
function mergeGeoms(parts: BufferGeometry[]): BufferGeometry {
  let totalVerts = 0;
  for (const g of parts) totalVerts += g.getAttribute('position').count;
  const pos = new Float32Array(totalVerts * 3);
  const nrm = new Float32Array(totalVerts * 3);
  const col = new Float32Array(totalVerts * 4);
  const uvs = new Float32Array(totalVerts * 2);
  let off = 0;
  for (const g of parts) {
    const p = g.getAttribute('position') as BufferAttribute;
    const n = g.getAttribute('normal') as BufferAttribute;
    const c = g.getAttribute('color') as BufferAttribute;
    const u = g.getAttribute('uv') as BufferAttribute;
    pos.set(p.array as Float32Array, off * 3);
    nrm.set(n.array as Float32Array, off * 3);
    col.set(c.array as Float32Array, off * 4);
    uvs.set(u.array as Float32Array, off * 2);
    off += p.count;
    g.dispose();
  }
  const out = new BufferGeometry();
  out.setAttribute('position', new BufferAttribute(pos, 3));
  out.setAttribute('normal', new BufferAttribute(nrm, 3));
  out.setAttribute('color', new BufferAttribute(col, 4));
  out.setAttribute('uv', new BufferAttribute(uvs, 2));
  return out;
}

/** Map local xz coords cleanly into `ATLAS_UV.basaltMoss` for seamless volcanic basalt & moss grain. */
function assignBasaltUvs(geom: BufferGeometry): void {
  const pos = geom.getAttribute('position') as BufferAttribute;
  const uvs = new Float32Array(pos.count * 2);
  const { u0, v0, u1, v1 } = ATLAS_UV.basaltMoss;
  const du = u1 - u0;
  const dv = v1 - v0;
  for (let i = 0; i < pos.count; i++) {
    const u = Math.min(1, Math.max(0, pos.getX(i) * 0.72 + 0.5));
    const v = Math.min(1, Math.max(0, pos.getZ(i) * 0.72 + 0.5));
    uvs[i * 2] = u0 + u * du;
    uvs[i * 2 + 1] = v0 + v * dv;
  }
  geom.setAttribute('uv', new BufferAttribute(uvs, 2));
}

/** Mossy lava hummock ("hraun"): three rounded lava lumps grown together, dark rock at the foot, moss on top. */
function buildLavaMoundGeometry(detail = 2): BufferGeometry {
  const lobes: Array<[number, number, number, number]> = [
    [0, 0, 1.05, 1],
    [0.3, 0.17, 0.72, 0.74],
    [-0.28, -0.15, 0.68, 0.66],
  ];
  const parts = lobes.map(([ox, oz, rx, ry], l) => {
    const g = buildRockShape({ kind: 'lava', seed: 61 + l * 13 }, detail);
    const pos = g.getAttribute('position') as BufferAttribute;
    const nrm = g.getAttribute('normal') as BufferAttribute;
    const col = g.getAttribute('color') as BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      pos.setXYZ(i, ox + pos.getX(i) * rx, pos.getY(i) * ry, oz + pos.getZ(i) * rx);
      const moss = Math.min(1, Math.max(0, (pos.getY(i) - 0.08) / 0.4)) * (0.35 + 0.65 * Math.max(0, nrm.getY(i)));
      const shade = col.getX(i) * (0.55 + 0.45 * moss);
      col.setXYZW(i, shade * (0.9 + 0.1 * moss), shade * (0.9 + 0.18 * moss), shade * (0.94 - 0.2 * moss), Math.min(1, Math.max(0, (nrm.getY(i) - 0.45) / 0.5)));
    }
    assignBasaltUvs(g);
    return g;
  });
  return mergeGeoms(parts);
}

/** Gnarled low sub-arctic dwarf birch / willow scrub bush built of crossed botanical birch-sprig cards (18 tris). */
function buildScrubGeometry(): BufferGeometry {
  const cards = 3;
  const pos: number[] = [];
  const nrm: number[] = [];
  const col: number[] = [];
  const uvs: number[] = [];
  const { u0, v0, u1, v1 } = ATLAS_UV.birch;

  for (let c = 0; c < cards; c++) {
    const ang = (c / cards) * Math.PI + 0.22;
    const ox = (geomHash(c * 71 + 3) - 0.5) * 0.14;
    const oz = (geomHash(c * 113 + 9) - 0.5) * 0.14;
    const hw = 0.48 + 0.12 * geomHash(c * 41);
    const ht = 0.85 + 0.20 * geomHash(c * 97);
    const dx = Math.cos(ang) * hw;
    const dz = Math.sin(ang) * hw;
    const nx = -Math.sin(ang) * 0.45;
    const ny = 0.89;
    const nz = Math.cos(ang) * 0.45;

    pos.push(
      ox - dx, -0.06, oz - dz, ox + dx, -0.06, oz + dz, ox + dx, ht, oz + dz,
      ox - dx, -0.06, oz - dz, ox + dx, ht, oz + dz, ox - dx, ht, oz - dz,
    );
    for (let v = 0; v < 6; v++) nrm.push(nx, ny, nz);
    uvs.push(u0, v0, u1, v0, u1, v1, u0, v0, u1, v1, u0, v1);
    col.push(
      0.34, 0.35, 0.32, 0.0,
      0.34, 0.35, 0.32, 0.0,
      1.04, 1.04, 0.94, 0.45,
      0.34, 0.35, 0.32, 0.0,
      1.04, 1.04, 0.94, 0.45,
      1.04, 1.04, 0.94, 0.45,
    );
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(nrm), 3));
  g.setAttribute('color', new BufferAttribute(new Float32Array(col), 4));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
  return g;
}

/** Dwarf birch and willow without their leaves: a low spray of thin reddish-brown twigs, 1 m tall and about 1 m wide here. */
function buildBareScrubGeometry(stems = 17, side = 4, thick = 1): BufferGeometry {
  const rand = shapeRandom(977);
  const pos: number[] = [];
  const nrm: number[] = [];
  const col: number[] = [];
  const uvs: number[] = [];
  const { u0, v0, u1, v1 } = ATLAS_UV.basaltMoss;
  const twig = (x: number, y: number, z: number, a: number, out: number, up: number, w: number, tone: number): [number, number, number] => {
    const [ca, sa] = [Math.cos(a), Math.sin(a)];
    const tip: [number, number, number] = [x + ca * out, y + up, z + sa * out];
    pos.push(x + sa * w * thick, y, z - ca * w * thick, x - sa * w * thick, y, z + ca * w * thick, ...tip);
    for (let k = 0; k < 3; k++) {
      nrm.push(ca * 0.5, 0.8, sa * 0.5);
      uvs.push((u0 + u1) / 2, (v0 + v1) / 2);
    }
    const foot = tone * (0.5 + 0.5 * Math.min(1, y + 0.3));
    col.push(foot, foot, foot, 0, foot, foot, foot, 0, tone * 1.2, tone * 1.15, tone * 1.1, 0.5);
    return tip;
  };
  for (let i = 0; i < stems; i++) {
    const a = rand() * Math.PI * 2;
    const r = 0.26 * Math.sqrt(rand());
    const [x, z] = [Math.cos(a) * r, Math.sin(a) * r];
    const [out, up, tone] = [0.08 + 0.3 * rand(), 0.55 + 0.45 * rand(), 0.75 + 0.5 * rand()];
    twig(x, -0.08, z, a, out, up, 0.02, tone);
    // Side twigs from part of the way up each stem.
    for (let k = 0; k < side; k++) {
      const t = 0.3 + 0.5 * rand();
      const b = a + (rand() - 0.5) * 3.4;
      twig(x + Math.cos(a) * out * t, -0.08 + up * t, z + Math.sin(a) * out * t, b, 0.1 + 0.2 * rand(), up * (0.2 + 0.3 * rand()), 0.012, tone);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(nrm), 3));
  g.setAttribute('color', new BufferAttribute(new Float32Array(col), 4));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
  return g;
}

/**
 * Dead grass standing out of the snow: seven loose tufts of thin blades spread over about 4 m, so one instance covers a stretch of ground.
 * The blades are 1 m tall here and the instance's height makes them 20 to 55 cm.
 */
function buildTuftGeometry(bladeHalfM = 0.013, blades = 24): BufferGeometry {
  const rand = shapeRandom(20231);
  const pos: number[] = [];
  const nrm: number[] = [];
  const col: number[] = [];
  const uvs: number[] = [];
  const { u0, v0, u1, v1 } = ATLAS_UV.basaltMoss;
  const [um, vm] = [(u0 + u1) / 2, (v0 + v1) / 2];
  for (let t = 0; t < 7; t++) {
    const around = rand() * Math.PI * 2;
    const from = t === 0 ? 0 : 1.2 + 2.2 * rand();
    const [cx, cz] = [Math.cos(around) * from, Math.sin(around) * from];
    const size = 0.55 + 0.45 * rand();
    for (let b = 0; b < blades; b++) {
      const a = rand() * Math.PI * 2;
      const [ca, sa] = [Math.cos(a), Math.sin(a)];
      const root = 0.17 * Math.sqrt(rand());
      const lean = root + (0.03 + 0.3 * rand() ** 1.5) * size;
      const tall = (0.45 + 0.55 * rand()) * size;
      const w = bladeHalfM;
      const tone = 0.75 + 0.5 * rand();
      const blade = [[ca * root + sa * w, -0.05, sa * root - ca * w, 0.45], [ca * root - sa * w, -0.05, sa * root + ca * w, 0.45], [ca * lean, tall, sa * lean, 1.1]] as const;
      for (const [x, y, z, shade] of blade) {
        pos.push(cx + x, y, cz + z);
        nrm.push(ca * 0.3, 0.92, sa * 0.3);
        uvs.push(um, vm);
        col.push(shade * tone, shade * tone, shade * tone, 0.25 * Math.max(0, y));
      }
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(nrm), 3));
  g.setAttribute('color', new BufferAttribute(new Float32Array(col), 4));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
  return g;
}

/** Low splayed arctic heather & sedge tussock clump (slender botanical rosette, UV-textured). */
function buildTussockGeometry(): BufferGeometry {
  const blades = 9;
  const pos: number[] = [];
  const nrm: number[] = [];
  const col: number[] = [];
  const uvs: number[] = [];
  const { u0, v0, u1, v1 } = ATLAS_UV.basaltMoss;
  const uMid = (u0 + u1) * 0.5;
  for (let b = 0; b < blades; b++) {
    const a = (b / blades) * Math.PI * 2 + (geomHash(b * 37) - 0.5) * 0.32;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const tx = -sa;
    const tz = ca;
    const w0 = 0.055;
    const rOut = 0.36 + 0.14 * geomHash(b * 91 + 5);
    const hTop = 0.62 + 0.28 * geomHash(b * 53 + 11);
    const x0 = ca * 0.04 - tx * w0;
    const z0 = sa * 0.04 - tz * w0;
    const x1 = ca * 0.04 + tx * w0;
    const z1 = sa * 0.04 + tz * w0;
    const xt = ca * rOut;
    const zt = sa * rOut;
    const nx = ca * 0.35;
    const ny = 0.93;
    const nz = sa * 0.35;
    pos.push(x0, -0.06, z0, x1, -0.06, z1, xt, hTop, zt);
    nrm.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
    uvs.push(u0, v0, u1, v0, uMid, v1);
    col.push(0.38, 0.38, 0.34, 0, 0.38, 0.38, 0.34, 0, 1.08, 1.06, 0.94, 0.6);
    pos.push(x1, -0.06, z1, x0, -0.06, z0, xt, hTop, zt);
    nrm.push(-nx, ny, -nz, -nx, ny, -nz, -nx, ny, -nz);
    uvs.push(u1, v0, u0, v0, uMid, v1);
    col.push(0.38, 0.38, 0.34, 0, 0.38, 0.38, 0.34, 0, 1.08, 1.06, 0.94, 0.6);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(nrm), 3));
  g.setAttribute('color', new BufferAttribute(new Float32Array(col), 4));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
  return g;
}

/** Shares the rocks out over the three shapes: blocks, slabs, lava blocks. */
export function splitRocks(buf: Float32Array, n: number): Float32Array[] {
  const out: number[][] = [[], [], []];
  for (let i = 0; i < n; i++) {
    const o = i * COVER_STRIDE;
    const pick = geomHash(Math.round(buf[o]! * 8) * 31 + Math.round(buf[o + 1]! * 8));
    out[pick < 0.4 ? 0 : pick < 0.68 ? 1 : 2]!.push(...buf.subarray(o, o + COVER_STRIDE));
  }
  return out.map((a) => new Float32Array(a));
}

const COVER_PALETTE = {
  rock: [new Color('#26292e'), new Color('#474a4f')] as const,
  lavaMound: [new Color('#2a311e'), new Color('#42482c')] as const,
  scrub: [new Color('#27351b'), new Color('#444f29')] as const,
  tussock: [new Color('#3c3e24'), new Color('#554f30')] as const,
  twigs: [new Color('#4a3a33'), new Color('#6b5344')] as const,
  /** Desert: weathered tan and brown stone; sagebrush and creosote. */
  desertRock: [new Color('#5d4a39'), new Color('#9a826a')] as const,
  sage: [new Color('#4a4e33'), new Color('#7f8266')] as const,
  straw: [new Color('#6a5a3a'), new Color('#9a8455')] as const,
};

function makeCoverMaterial(
  sway: ReturnType<typeof newTreeSway>,
  fadeRange: { value: Vector3 },
  withSway: boolean,
  alphaTestCards = false,
  photo: { layer: number; topLayer: number; gain: number; mats: { tex: TslVal; on: TslVal } } | null = null,
  straw = false,
): MeshStandardNodeMaterial {
  const uSway = uniform(sway.value);
  const uCoverFade = uniform(fadeRange.value);
  const mat = new MeshStandardNodeMaterial({
    roughness: 0.88,
    metalness: 0.0,
    side: alphaTestCards || straw ? DoubleSide : FrontSide,
  });
  mat.onBeforeRender = () => {
    uSway.value.copy(sway.value);
    uCoverFade.value.copy(fadeRange.value);
  };

  const aLook = attribute('aSnowMix', 'vec2') as unknown as TslVal; // how snowy, yaw
  const aSnowMix = aLook.x;
  const aCoverH = attribute('aCoverH', 'vec4') as unknown as TslVal; // worldX, worldY(north), instanceHeight, instanceWidth
  const coverOrgXZ = vec2(aCoverH.x, aCoverH.y.negate());

  if (withSway) {
    mat.positionNode = Fn(() => {
      const p = positionLocal.toVar();
      const bend = clamp(positionGeometry.y, 0.0, 1.0);
      const b2 = bend.mul(bend);
      const sw = uSway.z;
      const t = uSway.w;
      const ph = coverOrgXZ.x.mul(0.41).add(coverOrgXZ.y.mul(0.57));
      const gust = float(0.5).add(sin(t.mul(0.65).sub(dot(coverOrgXZ, uSway.xy).mul(0.018))).mul(0.5));
      const swayAmp = float(0.06).add(sin(t.mul(4.2).add(ph)).mul(0.05)).mul(sw).mul(float(0.4).add(gust.mul(0.6))).mul(aCoverH.z).mul(b2);
      p.x.addAssign(uSway.x.mul(swayAmp));
      p.z.addAssign(uSway.y.mul(swayAmp));
      return applyPlanetCurvatureInstancedNode(p, coverOrgXZ, aCoverH.z);
    })();
  } else {
    mat.positionNode = applyPlanetCurvatureInstancedNode(positionLocal, coverOrgXZ, aCoverH.z);
  }

  const vCoverPres = float(1.0).sub(smoothstep(uCoverFade.x, uCoverFade.y, length(vec3(coverOrgXZ.sub(cameraPosition.xz), uCoverFade.z)))).toVarying('vCoverPres');
  const vSnow = aSnowMix.toVarying('vCoverSnow');
  const vCovUv = uv().toVarying('vCoverUv');
  const vCol = vertexColor();
  const atlas = getFloraAtlas();
  const cOcRel = positionWorld.sub(cameraPosition);
  const cTrueY = positionWorld.y.add(planetCurvatureDropNode(positionWorld.xz));
  const cloudVis = wxGroundSunVisNode(vec2(cOcRel.x, cOcRel.z.negate()), cTrueY).toVar();
  // Photo of real rock, laid on from the side each face points to, in metres, so big and small rocks have the same grain.
  const vMetres = positionGeometry.mul(vec3(aCoverH.w, aCoverH.z, aCoverH.w)).toVarying('vCoverM');
  const vShift = fract(aCoverH.xy.mul(0.37)).mul(7.0).toVarying('vCoverShift');
  const vObjNrm = normalGeometry.toVarying('vCoverN');
  const vYaw = vec2(cos(aLook.y), sin(aLook.y)).toVarying('vCoverYaw');
  /** `packed` reads the normal and roughness half of the photo, otherwise its colour. */
  const readPhoto = (tex: TslVal, layers: { layer: number; topLayer: number }, packed: boolean): { t: TslVal; top: TslVal; side: TslVal } => {
    const p = vMetres.add(vec3(vShift.x, 0, vShift.y)).div(ROCK_PHOTO_M).toVar();
    const [px, py] = [dFdx(p).toVar(), dFdy(p).toVar()];
    const n = abs(vObjNrm).toVar();
    const top = step(max(n.x, n.z), n.y).toVar();
    const side = step(n.z, n.x).toVar(); // 1 = seen along x
    const pick = (v: TslVal): TslVal => mix(mix(v.xy, v.zy, side), v.xz, top) as unknown as TslVal;
    const layer = int(mix(float(layers.layer), float(layers.topLayer), top).add(packed ? MATERIAL_SLOT_COUNT + 0.5 : 0.5));
    return { t: texArrayGrad(tex as never, pick(p as unknown as TslVal), layer as unknown as TslVal, pick(px as unknown as TslVal), pick(py as unknown as TslVal)).toVar(), top, side };
  };
  if (photo) {
    mat.normalNode = Fn(() => {
      const { t, top, side } = readPhoto(photo.mats.tex, photo, true);
      const b = t.xy.mul(2.0).sub(1.0).mul(vec2(1, -1)).mul(photo.mats.on).mul(ROCK_BUMP).toVar(); // the photo's green points up its picture
      const o = mix(mix(vec3(b.x, b.y, 0), vec3(0, b.y, b.x), side), vec3(b.x, 0, b.y), top).toVar();
      const w = vec3(o.x.mul(vYaw.x).add(o.z.mul(vYaw.y)), o.y, o.z.mul(vYaw.x).sub(o.x.mul(vYaw.y)));
      return normalize(cameraViewMatrix.mul(vec4(normalize(normalWorldGeometry.add(w)), 0)).xyz);
    })() as never;
  }
  mat.receivedShadowNode = Fn(([s]: [TslVal]) => s.mul(mix(0.18, 1.0, cloudVis))) as never;

  mat.colorNode = Fn(() => {
    const texSample = texture(atlas.colorTex, vCovUv).toVar();
    const cardCover = (alphaTestCards ? coverageAlpha(texSample.a, 0.32) : float(1.0)).toVar();
    if (alphaTestCards) {
      Discard(cardCover.lessThan(coverageCutoffThreshold(viewportCoordinate.xy)));
    }
    const detailSample = texture(atlas.detailTex, vCovUv).toVar();

    // NodeMaterial auto-multiplies colorNode by vInstanceColor when InstancedMesh has instanceColor;
    // un-tint pure alpine snow dusting so dark volcanic palette doesn't muddy bright snow caps.
    const instCol = varyingProperty('vec3', 'vInstanceColor');
    const snowUntint = vec3(0.86, 0.90, 0.95).div(max(instCol, vec3(0.02)));
    // Rocks and mounds carry thick snow collars in winter so small boulders don't read as dark smudges on bright snowfields.
    const snowHere = alphaTestCards || straw || withSway ? vSnow : max(vSnow, climateTslUniforms.roofSnow.mul(0.98));
    const snowW = clamp(snowHere.mul(max(vCol.a, smoothstep(0.35, 0.72, climateTslUniforms.roofSnow).mul(0.55))).mul(0.94), 0.0, 0.94);
    const texturedRgb = vCol.rgb.mul(texSample.rgb).mul(detailSample.b).mul(1.16).toVar();
    // Dead grass takes its colour from the blade itself: the plant picture would turn it green.
    if (straw) texturedRgb.assign(vCol.rgb);
    if (photo) {
      const { t } = readPhoto(photo.mats.tex, photo, false);
      // The photo's own colour, a little towards this rock's tint; divided by that tint because the material multiplies it in.
      const stone = pow(t.rgb, vec3(2.2)).mul(photo.gain).mul(vCol.rgb).mul(mix(vec3(1.0), instCol.div(max(dot(instCol, vec3(0.333)), 0.01)), 0.5));
      texturedRgb.assign(mix(texturedRgb, stone.div(max(instCol, vec3(0.02))), photo.mats.on));
    }
    const covCol = mix(texturedRgb, snowUntint, snowW).mul(wxCloudShadowTintNode(cloudVis)).toVar();

    if (alphaTestCards || withSway) {
      const viewDir = normalize(cameraPosition.sub(positionWorld)).toVar();
      const sss = pow(clamp(dot(viewDir.negate(), atmoUniforms.sunDir), 0.0, 1.0), 3.0)
        .mul(clamp(wxTslUniforms.light.y, 0.0, 1.0))
        .mul(cloudVis)
        .mul(0.38);
      covCol.addAssign(covCol.mul(straw ? vec3(0.7, 0.6, 0.3) : vec3(0.65, 0.85, 0.25)).mul(sss));
    }

    const covWet = clamp(wxTslUniforms.light.w, 0.0, 1.0);
    return vec4(
      covCol.mul(mix(1.0, 0.78, covWet.mul(0.55))).mul(mix(0.74, 1.0, clamp(wxTslUniforms.light.y, 0.0, 1.0))),
      cardCover,
    );
  })();
  mat.alphaToCoverage = alphaTestCards;

  mat.opacityNode = Fn(() => {
    const covIgn = ignNode(viewportCoordinate.xy);
    Discard(vCoverPres.lessThanEqual(covIgn));
    return float(1.0);
  })();

  return mat;
}

export class WorldGroundCover {
  readonly group = new Group();
  private sway = newTreeSway();
  private rangeFar: number;
  private density: number;
  private rings: CoverRing[] = [];
  private pools = new Map<CoverKind, CoverPool>();
  private rockPhoto = { tex: texture(placeholderMaterialArray()), on: uniform(0) };
  private poolOriginX = Number.NaN;
  private poolOriginY = Number.NaN;
  private stat: GroundCoverStats = { patches: 0, drawn: 0, instances: 0, triangles: 0 };

  /** Keeps rocks and bushes off the roads the ground shader draws (RoadMap.onRoad). */
  onRoad: ((x: number, y: number) => boolean) | null = null;

  constructor(
    private data: LoadedWorld | null,
    private sim: World,
    private fields: Map<number, LandCoverField> | null,
    private exclusions: readonly CoverExclusion[] = [],
    profile: SceneryProfile = SCENERY_PROFILES.medium,
    _weatherUniforms?: WeatherUniforms,
    private airfieldMask?: AirfieldSurfaceMask,
    private snowlineM?: number,
    private desert = false,
  ) {
    if (desert) PHOTO.rock = MATERIAL_LAYERS.indexOf('pahoehoe');
    void _weatherUniforms;
    let rangeNear: number;
    let rangeSmall = 0; // loose stones and grass tufts: not on Low
    // Range & density tuned per scenery tier so frame rate stays locked high.
    if (profile.level === 'low') {
      this.rangeFar = 680;
      rangeNear = 460;
      this.density = 0.55;
    } else if (profile.level === 'high') {
      this.rangeFar = 1450;
      rangeNear = 960;
      rangeSmall = 420;
      this.density = 1.3;
    } else {
      this.rangeFar = 1080;
      rangeNear = 720;
      rangeSmall = 300;
      this.density = 1.0;
    }
    this.rangeNear = rangeNear;
    // From, to, and the camera's height above the ground: from high up everything is far away.
    const fadeMain = { value: new Vector3(this.rangeFar * 0.78, this.rangeFar, 0) };
    const fadeTussock = { value: new Vector3(rangeNear * 0.72, rangeNear, 0) };
    const fadeSmall = { value: new Vector3(rangeSmall * 0.6, rangeSmall, 0) };
    this.fades = [fadeMain.value, fadeTussock.value, fadeSmall.value];
    const rich = rangeSmall > 0;
    this.companions = rich;

    const mats = { tex: this.rockPhoto.tex as unknown as TslVal, on: this.rockPhoto.on as unknown as TslVal };
    const photo = (layer: number, topLayer: number, gain: number) => (rich ? { layer, topLayer, gain, mats } : null);
    const rock = (i: number, detail?: number): BufferGeometry => {
      const g = buildRockShape(ROCK_SHAPES[i]!, detail);
      assignBasaltUvs(g);
      return g;
    };
    const solid = (fade: { value: Vector3 }, p: ReturnType<typeof photo>) => makeCoverMaterial(this.sway, fade, false, false, p);
    const add = (kind: CoverKind, geo: BufferGeometry, mat: MeshStandardNodeMaterial, cap: number) =>
      this.pools.set(kind, this.createPool(kind, geo, mat, cap));
    const rockMat = solid(fadeMain, photo(PHOTO.rock, PHOTO.rock, desert ? 1.0 : 2.4));
    add(KIND.block, rock(0, rich ? undefined : 1), rockMat, 6144);
    add(KIND.lava, rock(2, rich ? undefined : 1), rockMat, 6144);
    add(KIND.slab, rock(1, rich ? undefined : 1), rich ? solid(fadeMain, photo(PHOTO.ledge, PHOTO.rock, 1.1)) : rockMat, 6144);
    add(KIND.mound, buildLavaMoundGeometry(), solid(fadeMain, photo(PHOTO.rock, PHOTO.moss, 1.5)), 12288);
    // With snow on low ground it is winter: the birches are bare.
    this.winter = desert || (snowlineM ?? 690) < 450;
    add(KIND.scrub, this.winter ? buildBareScrubGeometry() : buildScrubGeometry(), makeCoverMaterial(this.sway, fadeMain, profile.treeSway, !this.winter, null, this.winter), 12288);
    const straw = this.winter && rich;
    add(KIND.tussock, straw ? buildTuftGeometry(0.007) : buildTussockGeometry(), makeCoverMaterial(this.sway, fadeTussock, profile.treeSway, false, null, straw), 12288);
    if (rich) {
      const simple = (kind: CoverKind, geo: BufferGeometry): void => {
        const near = this.pools.get(kind)!;
        this.simple.set(kind, this.createPool(kind, geo, near.mat, near.cap));
      };
      simple(KIND.block, rock(0, 1));
      simple(KIND.lava, rock(2, 1));
      simple(KIND.slab, rock(1, 1));
      simple(KIND.mound, buildLavaMoundGeometry(1));
      if (this.winter) simple(KIND.scrub, buildBareScrubGeometry(12, 1, 2.4));
      if (straw) simple(KIND.tussock, buildTuftGeometry(0.016, 6));
    }
    this.rings.push({ patchM: COVER_PATCH_M, rangeM: this.rangeFar, simpleM: rich ? SIMPLE_M : 0, kinds: WIDE_KINDS, patches: new Map(), shade: rich ? new GroundShade(this.rangeFar * 0.55, 8192) : null, fill: (px, py) => this.fillWide(px, py) });
    if (rich) {
      add(KIND.stone, rock(0, 1), solid(fadeSmall, photo(PHOTO.rock, PHOTO.rock, desert ? 1.0 : 2.4)), 8192);
      add(KIND.tuft, buildTuftGeometry(), makeCoverMaterial(this.sway, fadeSmall, profile.treeSway, false, null, true), 8192);
      const near = this.pools.get(KIND.tuft)!;
      this.simple.set(KIND.tuft, this.createPool(KIND.tuft, buildTuftGeometry(0.032, 8), near.mat, near.cap));
      this.rings.push({ patchM: NEAR_PATCH_M, rangeM: rangeSmall, simpleM: SIMPLE_TUFT_M, kinds: NEAR_KINDS, patches: new Map(), shade: new GroundShade(rangeSmall * 0.8, 8192), fill: (px, py) => this.fillNear(px, py) });
    }
    for (const ring of this.rings) if (ring.shade) this.group.add(ring.shade.mesh);
  }

  private rangeNear: number;
  private fades: Vector3[];
  /** The same kinds in fewer triangles, for patches that are far away. */
  private simple = new Map<CoverKind, CoverPool>();
  private companions = false;
  /** Bare bushes and dry grass: winter in the north, always in a desert. */
  private winter = false;

  /** The ground's photo materials, once they have loaded; off when the player turns them off. */
  setMaterials(m: CoverMaterials): void {
    if (m.on) this.rockPhoto.tex.value = m.texture;
    this.rockPhoto.on.value = m.on ? 1 : 0;
  }

  private createPool(kind: CoverKind, baseGeo: BufferGeometry, mat: MeshStandardNodeMaterial, cap: number): CoverPool {
    const geo = new BufferGeometry();
    geo.setAttribute('position', baseGeo.getAttribute('position'));
    geo.setAttribute('normal', baseGeo.getAttribute('normal'));
    geo.setAttribute('color', baseGeo.getAttribute('color'));
    geo.setAttribute('uv', baseGeo.getAttribute('uv'));
    const snowAttr = new InstancedBufferAttribute(new Float32Array(cap * 2), 2);
    const coverHAttr = new InstancedBufferAttribute(new Float32Array(cap * 4), 4);
    geo.setAttribute('aSnowMix', snowAttr);
    geo.setAttribute('aCoverH', coverHAttr);
    const mesh = new InstancedMesh(geo, mat, cap);
    mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    mesh.count = 0;
    mesh.frustumCulled = false;
    mesh.visible = false;
    mesh.receiveShadow = true;
    this.group.add(mesh);
    return {
      kind,
      mesh,
      geo,
      baseGeo,
      mat,
      tris: baseGeo.getAttribute('position').count / 3,
      cap,
      snowAttr,
      coverHAttr,
    };
  }

  private ensurePoolCap(pools: Map<CoverKind, CoverPool>, kind: CoverKind, needed: number): CoverPool {
    const cur = pools.get(kind)!;
    if (needed <= cur.cap) return cur;
    this.group.remove(cur.mesh);
    cur.geo.dispose();
    cur.mesh.dispose();
    const next = this.createPool(kind, cur.baseGeo, cur.mat, Math.max(cur.cap * 2, needed));
    pools.set(kind, next);
    return next;
  }

  /** Set live wind from the weather rig so dwarf birch scrub & heather tussocks sway in gusts. */
  setWind(fromDeg: number, speedMs: number, timeS: number): void {
    const [dx, dy] = travelDirection(fromDeg);
    this.sway.value.set(dx, -dy, swayStrength(speedMs), timeS);
  }

  private buildKindData(
    kind: CoverKind,
    buf: Float32Array,
    count: number,
    palette: readonly [Color, Color],
  ): CoverKindData | null {
    if (count === 0) return null;
    const matrices = new Float32Array(count * 16);
    const colors = new Float32Array(count * 3);
    const snow = new Float32Array(count * 2);
    const coverH = new Float32Array(count * 4);
    const tmp = new Color();
    const [dark, light] = palette;

    for (let i = 0; i < count; i++) {
      const o = i * COVER_STRIDE;
      const wx = buf[o]!;
      const wy = buf[o + 1]!;
      const h = buf[o + 2]!;
      const w = buf[o + 3]!;
      const ht = buf[o + 4]!;
      const yaw = buf[o + 5]!;
      const tint = buf[o + 6]!;
      snow[i * 2] = buf[o + 7]!;
      snow[i * 2 + 1] = yaw;
      coverH[i * 4] = wx;
      coverH[i * 4 + 1] = wy;
      coverH[i * 4 + 2] = ht;
      coverH[i * 4 + 3] = w;

      const cs = Math.cos(yaw);
      const sn = Math.sin(yaw);
      const k = i * 16;
      matrices[k] = cs * w; matrices[k + 1] = 0; matrices[k + 2] = -sn * w; matrices[k + 3] = 0;
      matrices[k + 4] = 0; matrices[k + 5] = ht; matrices[k + 6] = 0; matrices[k + 7] = 0;
      matrices[k + 8] = sn * w; matrices[k + 9] = 0; matrices[k + 10] = cs * w; matrices[k + 11] = 0;
      matrices[k + 12] = wx; matrices[k + 13] = h - SINK_M[kind]!; matrices[k + 14] = -wy; matrices[k + 15] = 1;

      tmp.copy(dark).lerp(light, tint);
      colors[i * 3] = tmp.r;
      colors[i * 3 + 1] = tmp.g;
      colors[i * 3 + 2] = tmp.b;
    }

    const strength = this.companions ? (SHADE_STRENGTH[kind] ?? 0) : 0;
    let shade: Float32Array | null = null;
    if (strength > 0) {
      const { heightAt } = this.patchInput(0, 0);
      shade = new Float32Array(count * SHADE_FLOATS);
      for (let i = 0; i < count; i++) {
        const o = i * COVER_STRIDE;
        const [x, y, h] = [buf[o]!, buf[o + 1]!, buf[o + 2]!];
        // Rocks are about 0.8 of their nominal height above the ground.
        shade.set([x, h, -y, buf[o + 3]! * 0.42, buf[o + 4]! * 0.8, (heightAt(x + 3, y) - h) / 3, (heightAt(x, y + 3) - h) / 3, strength], i * SHADE_FLOATS);
      }
    }
    return { kind, count, matrices, colors, snow, coverH, shade };
  }

  private patchInput(x0: number, y0: number): CoverPatchInput {
    const g = this.data?.grid ?? null;
    const fMap = this.fields;
    const smooth = (x: number, y: number) => this.sim.groundHeight(x, y);
    return {
      x0,
      y0,
      heightAt: g ? (x, y) => meshHeightAt(g, smooth, x, y) : smooth,
      landByteAt: g && fMap ? (x, y) => sampleLandByte(x, y, g, fMap) : undefined,
      density: this.density,
      companions: this.companions,
      desert: this.desert,
      snowlineM: this.snowlineM,
      exclusions: this.airfieldMask ? undefined : this.exclusions,
      isExcluded: this.airfieldMask || this.onRoad ? (x, y) => (this.airfieldMask?.isClearedForObstacles(x, y) ?? false) || (this.onRoad?.(x, y) ?? false) : undefined,
    };
  }

  private fillWide(px: number, py: number): Array<CoverKindData | null> {
    const plan = generateGroundCoverPatch(this.patchInput(px * COVER_PATCH_M, py * COVER_PATCH_M));
    const [block, slab, lava] = splitRocks(plan.rock, plan.nRock);
    return [
      this.buildKindData(KIND.block, block!, block!.length / COVER_STRIDE, this.desert ? COVER_PALETTE.desertRock : COVER_PALETTE.rock),
      this.buildKindData(KIND.slab, slab!, slab!.length / COVER_STRIDE, this.desert ? COVER_PALETTE.desertRock : COVER_PALETTE.rock),
      this.buildKindData(KIND.lava, lava!, lava!.length / COVER_STRIDE, this.desert ? COVER_PALETTE.desertRock : COVER_PALETTE.rock),
      this.buildKindData(KIND.mound, plan.lavaMound, plan.nLavaMound, COVER_PALETTE.lavaMound),
      this.buildKindData(KIND.scrub, plan.scrub, plan.nScrub, this.desert ? COVER_PALETTE.sage : this.winter ? COVER_PALETTE.twigs : COVER_PALETTE.scrub),
      this.buildKindData(KIND.tussock, plan.tussock, plan.nTussock, this.winter && this.companions ? COVER_PALETTE.straw : COVER_PALETTE.tussock),
    ];
  }

  private fillNear(px: number, py: number): Array<CoverKindData | null> {
    const plan = generateNearCoverPatch(this.patchInput(px * NEAR_PATCH_M, py * NEAR_PATCH_M));
    return [
      this.buildKindData(KIND.stone, plan.stone, plan.nStone, this.desert ? COVER_PALETTE.desertRock : COVER_PALETTE.rock),
      this.buildKindData(KIND.tuft, plan.tuft, plan.nTuft, COVER_PALETTE.straw),
    ];
  }

  private rebuildPools(ring: CoverRing, ox: number, oy: number): void {
    if (ring.shade) {
      const parts: Float32Array[] = [];
      for (const patch of ring.patches.values()) if (patch.visible && patch.close) for (const kd of patch.kinds) if (kd?.shade) parts.push(kd.shade);
      ring.shade.set(parts, ox, -oy);
    }
    for (const kind of ring.kinds) {
      const near: CoverKindData[] = [];
      const far: CoverKindData[] = [];
      const simple = this.simple.has(kind);
      for (const patch of ring.patches.values()) {
        if (!patch.visible || patch.empty || (kind === KIND.tussock && !patch.close)) continue;
        const kd = patch.kinds.find((k) => k?.kind === kind);
        if (kd) (simple && patch.far ? far : near).push(kd);
      }
      this.fillPool(this.pools, kind, near, ox, oy);
      if (simple) this.fillPool(this.simple, kind, far, ox, oy);
    }
  }

  private fillPool(pools: Map<CoverKind, CoverPool>, kind: CoverKind, data: readonly CoverKindData[], ox: number, oy: number): void {
    const total = data.reduce((sum, kd) => sum + kd.count, 0);
    const pool = this.ensurePoolCap(pools, kind, total);
    const dstMat = pool.mesh.instanceMatrix.array as Float32Array;
    const dstCol = pool.mesh.instanceColor!.array as Float32Array;
    const dstSnow = pool.snowAttr.array as Float32Array;
    const dstCoverH = pool.coverHAttr.array as Float32Array;
    let off = 0;
    for (const kd of data) {
      dstMat.set(kd.matrices, off * 16);
      for (let i = 0; i < kd.count; i++) {
        const base = (off + i) * 16;
        dstMat[base + 12]! -= ox;
        dstMat[base + 14]! += oy;
      }
      dstCol.set(kd.colors, off * 3);
      dstSnow.set(kd.snow, off * 2);
      dstCoverH.set(kd.coverH, off * 4);
      off += kd.count;
    }
    if (total > 0) {
      pool.mesh.instanceMatrix.needsUpdate = true;
      pool.mesh.instanceColor!.needsUpdate = true;
      pool.snowAttr.needsUpdate = true;
      pool.coverHAttr.needsUpdate = true;
    }
    pool.mesh.position.set(ox, 0, -oy);
    pool.mesh.count = total;
    pool.mesh.visible = total > 0;
  }

  /** Stream ground cover patches around the camera. At most `maxNew` patches are built per frame to prevent hitches. */
  update(camera: { x: number; y?: number; z: number }, maxNew = 2, vel?: { vx: number; vy: number }, camFwd?: { x: number; z: number }): void {
    // High-altitude fast-skip: above 2,200 m AGL ground cover props have completely dissolved out.
    const cx = camera.x;
    const cy = -camera.z;
    const leadX = (vel?.vx ?? 0) * 1.1;
    const leadY = (vel?.vy ?? 0) * 1.1;
    const sector = camFwd ? quantizeHeadingSector(camFwd.x, -camFwd.z) : null;
    const altAgl = (camera.y ?? 0) - this.sim.groundHeight(cx, cy);
    for (const fade of this.fades) fade.z = Math.max(0, altAgl);
    if (altAgl > this.rangeFar) {
      for (const ring of this.rings) for (const patch of ring.patches.values()) patch.visible = false;
      for (const pools of [this.pools, this.simple]) for (const pool of pools.values()) pool.mesh.visible = false;
      for (const ring of this.rings) if (ring.shade) ring.shade.mesh.visible = false;
      this.stat = { patches: 0, drawn: 0, instances: 0, triangles: 0 };
      return;
    }

    let moved = false;
    if (!Number.isFinite(this.poolOriginX) || Math.abs(cx - this.poolOriginX) > 10000 || Math.abs(cy - this.poolOriginY) > 10000) {
      this.poolOriginX = Math.round(cx / 10000) * 10000;
      this.poolOriginY = Math.round(cy / 10000) * 10000;
      moved = true;
    }
    this.stat = { patches: 0, drawn: 0, instances: 0, triangles: 0 };
    for (const ring of this.rings) {
      if (this.updateRing(ring, cx, cy, Math.max(0, altAgl), leadX, leadY, sector, maxNew) || moved) this.rebuildPools(ring, this.poolOriginX, this.poolOriginY);
    }
  }

  /** Streams one set of patches; true when what is drawn has changed. */
  private updateRing(ring: CoverRing, cx: number, cy: number, above: number, leadX: number, leadY: number, sector: ReturnType<typeof quantizeHeadingSector> | null, maxNew: number): boolean {
    const { patchM, rangeM, patches } = ring;
    let dirty = false;
    const rCells = Math.ceil((rangeM + patchM * 0.5) / patchM);
    const pxc = Math.floor(cx / patchM);
    const pyc = Math.floor(cy / patchM);
    const wanted: Array<{ id: string; px: number; py: number; d: number }> = [];
    const count = (patch: CoverPatch): void => {
      for (const kd of patch.kinds) {
        if (!kd) continue;
        this.stat.drawn++;
        this.stat.instances += kd.count;
        if (kd.kind === KIND.tussock && !patch.close) continue;
        this.stat.triangles += kd.count * ((patch.far ? this.simple.get(kd.kind) : undefined) ?? this.pools.get(kd.kind)!).tris;
      }
    };
    const edgeDistance = (px: number, py: number): number => Math.hypot(
      above,
      Math.max(Math.abs(cx - (px + 0.5) * patchM) - patchM * 0.5, 0),
      Math.max(Math.abs(cy - (py + 0.5) * patchM) - patchM * 0.5, 0),
    );

    for (let dy = -rCells; dy <= rCells; dy++) {
      for (let dx = -rCells; dx <= rCells; dx++) {
        const px = pxc + dx;
        const py = pyc + dy;
        if (edgeDistance(px, py) > rangeM) continue;
        const bcx = (px + 0.5) * patchM;
        const bcy = (py + 0.5) * patchM;
        const inView = sector ? isBatchInViewSector(bcx - cx, bcy - cy, patchM * 0.71, sector.fwdE, sector.fwdN, 300) : true;
        const id = `${px}:${py}`;
        const existing = patches.get(id);
        if (!inView) {
          if (existing?.visible) {
            existing.visible = false;
            if (!existing.empty) dirty = true;
          }
          continue;
        }
        if (!existing) {
          // Patches in front of a fast jet come first.
          wanted.push({ id, px, py, d: Math.hypot(bcx - (cx + leadX), bcy - (cy + leadY)) });
          continue;
        }
        if (!existing.visible) {
          existing.visible = true;
          if (!existing.empty) dirty = true;
        }
        // A little slack each way, so a patch on the line does not change its shapes back and forth.
        const d = edgeDistance(px, py);
        const far = ring.simpleM > 0 && d > ring.simpleM + (existing.far ? -30 : 30);
        const close = d < this.rangeNear + (existing.close ? 30 : 0);
        if (far !== existing.far || close !== existing.close) {
          existing.far = far;
          existing.close = close;
          if (!existing.empty) dirty = true;
        }
        count(existing);
      }
    }

    wanted.sort((a, b) => a.d - b.d);
    for (const w of wanted.slice(0, maxNew)) {
      const kinds = ring.fill(w.px, w.py);
      const patch: CoverPatch = { px: w.px, py: w.py, kinds, visible: true, empty: kinds.every((k) => k === null), far: ring.simpleM > 0 && edgeDistance(w.px, w.py) > ring.simpleM, close: edgeDistance(w.px, w.py) < this.rangeNear };
      patches.set(w.id, patch);
      if (!patch.empty) dirty = true;
      count(patch);
    }

    // Hide patches beyond range and release ones far behind the aircraft.
    const dropDist = rangeM * 1.55 + patchM;
    for (const [id, patch] of patches) {
      const d = edgeDistance(patch.px, patch.py);
      if (d > dropDist) {
        if (patch.visible && !patch.empty) dirty = true;
        patches.delete(id);
      } else if (d > rangeM && patch.visible) {
        patch.visible = false;
        if (!patch.empty) dirty = true;
      }
    }
    this.stat.patches += patches.size;
    return dirty;
  }

  /** Build all ground cover patches around the starting point before the first frame. */
  prime(x: number, y: number): void {
    this.update({ x, y: this.sim.groundHeight(x, y) + 50, z: -y }, 400);
  }

  stats(): GroundCoverStats {
    return this.stat;
  }
}
