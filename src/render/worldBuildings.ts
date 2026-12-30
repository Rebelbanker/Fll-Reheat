import {
  BufferAttribute, BufferGeometry, Color, DataTexture, Group, InstancedBufferAttribute, InstancedMesh, LinearFilter, RGBAFormat, UnsignedByteType,
} from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import {
  abs, attribute, cameraPosition, clamp, dFdx, dFdy, dot, float, floor, Fn, fract, length, max, min, mix, normalGeometry, positionGeometry, positionWorld,
  sin, smoothstep, step, texture, uniform, varyingProperty, vec2, vec3, vertexColor,
} from 'three/tsl';
import type { World } from '../sim';
import type { BuildingTile } from '../world/buildingData';
import { isBatchInViewSector, isShadowBatchInView, quantizeHeadingSector } from '../world/frustumCull';
import {
  BUILDING_CELL_M, BUILDING_RANGE_M, buildingBatchShouldRelease, buildingBatchVisible, buildingClassOf, buildingIsPitched,
} from '../world/lod';
import type { LoadedWorld } from '../world/loadWorld';
import { SKY_LIGHT } from './sky';
import { getEnvTexture } from './textureLoader';
import { applyPlanetCurvatureInstancedNode, planetCurvatureDropNode } from './tsl/atmosphereNodes';
import { climateTslUniforms } from './tsl/climateNodes';
import { gnoise2Node, texSampleGrad, type TslVal } from './tsl/noiseNodes';
import { wxGroundSunVisNode, wxTslUniforms } from './tsl/weatherNodes';
import type { WeatherUniforms } from './weatherUniforms';

// Every building in Iceland, as boxes and little gabled houses. They are drawn in instanced batches, one batch per
// (tile, size class, square cell, shape). Big buildings are visible from far away and are few; small ones are numerous and are only
// drawn close up, so a batch of houses is created when you come within range and handed back when you leave (see lod.ts for the ranges).

type Shape = 0 | 1; // 0 = box with a flat roof, 1 = house with a gabled roof

interface BuildingBatchData {
  count: number;
  /** Local matrices whose translation entries `[12..14]` hold world-space `(x, ground - 1, -y)`. */
  matrices: Float32Array;
  colors: Float32Array;
  meta: Float32Array;
  /** World-space `(x, -y)` per instance for exact pre-instanceMatrix planet curvature drop. */
  worldXZ: Float32Array;
}

interface Batch {
  tile: BuildingTile;
  cls: number;
  shape: Shape;
  /** Centre of the cell, world axes (x east, y north). */
  cx: number;
  cy: number;
  half: number;
  ids: Uint32Array;
  data: BuildingBatchData | null;
  visible: boolean;
  /** 0 = near shadow-casting pool (inside CSM reach), 1 = far non-shadow pool. */
  shadowTier: 0 | 1;
  /** Holds long buildings, which are fitted to the ground as drawn; `spacing` = the height spacing they were last fitted to. */
  long: boolean;
  spacing: number;
}

interface BuildingPool {
  mesh: InstancedMesh;
  /** Chimneys, porches and roof plant of the near buildings: the same instances, but they throw no shadow (that would draw them four times a frame). */
  parts: InstancedMesh | null;
  geo: BufferGeometry;
  cap: number;
  metaAttr: InstancedBufferAttribute;
  worldXZAttr: InstancedBufferAttribute;
}

interface Binned {
  tile: BuildingTile;
  batches: Batch[];
}

/** Paint, as linear colours: houses, sheds and halls, front doors, chimneys. The first entries are the common ones, so they are listed more than once. */
const WHITE = [0.40, 0.40, 0.385] as const;
const CREAM = [0.37, 0.33, 0.245] as const;
const HOUSE_WALLS = [
  WHITE, CREAM, [0.24, 0.24, 0.235], WHITE, [0.36, 0.28, 0.12], [0.15, 0.235, 0.32], WHITE, [0.19, 0.28, 0.215], [0.165, 0.045, 0.035], CREAM, [0.30, 0.19, 0.115], [0.09, 0.115, 0.15],
] as const;
const SHED_WALLS = [
  [0.27, 0.28, 0.285], WHITE, [0.09, 0.165, 0.27], [0.20, 0.205, 0.21], CREAM, [0.14, 0.055, 0.045], [0.10, 0.18, 0.135], [0.115, 0.12, 0.13],
] as const;
const DOORS = [[0.20, 0.045, 0.03], [0.045, 0.09, 0.17], [0.11, 0.065, 0.035], [0.05, 0.12, 0.075], [0.38, 0.38, 0.37]] as const;
const CHIMNEYS = [[0.20, 0.20, 0.195], [0.21, 0.09, 0.06], [0.34, 0.33, 0.31]] as const;

export interface BuildingStats {
  tilesBinned: number;
  batches: number;
  batchesVisible: number;
  instancesVisible: number;
  trianglesVisible: number;
}

/**
 * Small parts that make a building more than a box: chimneys, porches, dormers, plant on flat roofs. Each corner is an anchor on the unit building plus an
 * offset in metres, so a chimney is a chimney's size on a cottage and on a barn. The shader leaves parts out by the building's size and its own number.
 */
export const PART = { body: 0, chimney: 1, porch: 2, dormer: 3, plant: 4 } as const;

interface Part {
  id: number;
  /** Anchor in the unit building (x along, y up, z across). */
  at: [number, number, number];
  /** Metres: from, to. */
  from: [number, number, number];
  to: [number, number, number];
  /** Top slopes down toward +z by this many metres. */
  slope?: number;
}

const HOUSE_PARTS: readonly Part[] = [
  { id: PART.chimney, at: [0.22, 1, 0.0], from: [-0.35, -0.7, -0.3], to: [0.35, 0.75, 0.3] },
  { id: PART.porch, at: [-0.18, 0, 0.5], from: [-1.3, 0, -0.1], to: [1.3, 3.5, 1.5], slope: 0.5 },
  { id: PART.dormer, at: [0.05, 0.8, 0.27], from: [-1.4, -0.9, -1.2], to: [1.4, 0.75, 1.1], slope: 0.25 },
];
const BOX_PARTS: readonly Part[] = [
  { id: PART.plant, at: [-0.22, 1, 0.12], from: [-1.6, -0.5, -1.2], to: [1.6, 1.5, 1.2] },
  { id: PART.plant, at: [0.27, 1, -0.16], from: [-1.0, -0.5, -1.0], to: [1.0, 1.0, 1.0] },
  { id: PART.chimney, at: [0.05, 1, 0.22], from: [-2.2, -0.5, -1.4], to: [2.2, 2.5, 1.4] },
];

/** A building's own shape (or none) and small parts, in one geometry. */
export function withParts(base: BufferGeometry | null, parts: readonly Part[]): BufferGeometry {
  const get = (n: string): number[] => (base ? Array.from(base.getAttribute(n).array as Float32Array) : []);
  const [pos, nor, col] = [get('position'), get('normal'), get('color')];
  const own: number[] = new Array((pos.length / 3) * 4).fill(0);
  for (const { id, at, from, to, slope = 0 } of parts) {
    const p = (x: number, y: number, z: number): number[] => [x ? to[0] : from[0], (y ? to[1] : from[1]) - (y && z ? slope : 0), z ? to[2] : from[2]];
    const face = (a: number[], b: number[], c: number[], d: number[], n: number[]): void => {
      for (const v of [a, b, c, a, c, d]) {
        pos.push(...at);
        nor.push(...n);
        col.push(1, 1, 1);
        own.push(v[0]!, v[1]!, v[2]!, id);
      }
    };
    const k = Math.hypot(slope, to[2] - from[2]);
    face(p(0, 0, 1), p(1, 0, 1), p(1, 1, 1), p(0, 1, 1), [0, 0, 1]);
    face(p(1, 0, 0), p(0, 0, 0), p(0, 1, 0), p(1, 1, 0), [0, 0, -1]);
    face(p(1, 0, 1), p(1, 0, 0), p(1, 1, 0), p(1, 1, 1), [1, 0, 0]);
    face(p(0, 0, 0), p(0, 0, 1), p(0, 1, 1), p(0, 1, 0), [-1, 0, 0]);
    face(p(0, 1, 1), p(1, 1, 1), p(1, 1, 0), p(0, 1, 0), [0, (to[2] - from[2]) / k, slope / k]);
  }
  const g = finish(pos, nor, col);
  g.setAttribute('aPart', new BufferAttribute(new Float32Array(own), 4));
  return g;
}

/** A unit box standing on y = 0 with a recessed flat roof deck and perimeter concrete parapet so roofs read with real architectural depth. */
export function buildingBoxGeometry(): BufferGeometry {
  const pos: number[] = [];
  const nor: number[] = [];
  const col: number[] = [];
  const quad = (a: number[], b: number[], c: number[], d: number[], n: number[], shade: number) => {
    for (const p of [a, b, c, a, c, d]) {
      pos.push(...p);
      nor.push(...n);
      col.push(shade, shade, shade);
    }
  };
  const x0 = -0.5, x1 = 0.5, z0 = -0.5, z1 = 0.5;
  const rx0 = -0.45, rx1 = 0.45, rz0 = -0.45, rz1 = 0.45;
  const deckY = 0.965;
  // Recessed inner roof deck
  quad([rx0, deckY, rz1], [rx1, deckY, rz1], [rx1, deckY, rz0], [rx0, deckY, rz0], [0, 1, 0], 0.94);
  // Top coping ring of perimeter parapet (y = 1.0)
  quad([x0, 1, rz0], [x1, 1, rz0], [x1, 1, z0], [x0, 1, z0], [0, 1, 0], 1.05); // N coping
  quad([x0, 1, z1], [x1, 1, z1], [x1, 1, rz1], [x0, 1, rz1], [0, 1, 0], 1.05); // S coping
  quad([x0, 1, rz1], [rx0, 1, rz1], [rx0, 1, rz0], [x0, 1, rz0], [0, 1, 0], 1.05); // W coping
  quad([rx1, 1, rz1], [x1, 1, rz1], [x1, 1, rz0], [rx1, 1, rz0], [0, 1, 0], 1.05); // E coping
  // Inner parapet walls surrounding roof deck
  quad([rx0, deckY, rz0], [rx1, deckY, rz0], [rx1, 1, rz0], [rx0, 1, rz0], [0, 0, 1], 0.85);
  quad([rx1, deckY, rz1], [rx0, deckY, rz1], [rx0, 1, rz1], [rx1, 1, rz1], [0, 0, -1], 0.85);
  quad([rx0, deckY, rz1], [rx0, deckY, rz0], [rx0, 1, rz0], [rx0, 1, rz1], [1, 0, 0], 0.85);
  quad([rx1, deckY, rz0], [rx1, deckY, rz1], [rx1, 1, rz1], [rx1, 1, rz0], [-1, 0, 0], 0.85);
  // Four exterior walls
  quad([x0, 0, z1], [x1, 0, z1], [x1, 1, z1], [x0, 1, z1], [0, 0, 1], 1); // +z wall
  quad([x1, 0, z0], [x0, 0, z0], [x0, 1, z0], [x1, 1, z0], [0, 0, -1], 1); // -z wall
  quad([x1, 0, z1], [x1, 0, z0], [x1, 1, z0], [x1, 1, z1], [1, 0, 0], 1); // +x wall
  quad([x0, 0, z0], [x0, 0, z1], [x0, 1, z1], [x0, 1, z0], [-1, 0, 0], 1); // -x wall
  return finish(pos, nor, col);
}

/** A unit gabled Icelandic house with pitched corrugated-roof overhang, underside eave soffits, and ridge cap. */
export function buildingHouseGeometry(): BufferGeometry {
  const pos: number[] = [];
  const nor: number[] = [];
  const col: number[] = [];
  const eave = 0.66;
  const eaveDrop = eave - 0.03;
  const quad = (a: number[], b: number[], c: number[], d: number[], n: number[], shade: number) => {
    for (const p of [a, b, c, a, c, d]) {
      pos.push(...p);
      nor.push(...n);
      col.push(shade, shade, shade);
    }
  };
  const tri = (a: number[], b: number[], c: number[], n: number[], shade: number) => {
    for (const p of [a, b, c]) {
      pos.push(...p);
      nor.push(...n);
      col.push(shade, shade, shade);
    }
  };
  const x0 = -0.5, x1 = 0.5, z0 = -0.5, z1 = 0.5;
  const ox0 = -0.54, ox1 = 0.54, oz0 = -0.55, oz1 = 0.55;
  const k = Math.hypot(1 - eaveDrop, oz1);
  const ny = oz1 / k;
  const nz = (1 - eaveDrop) / k;
  // Overhanging pitched roof planes + narrow ridge cap
  quad([ox0, eaveDrop, oz1], [ox1, eaveDrop, oz1], [ox1, 1, 0], [ox0, 1, 0], [0, ny, nz], 0.84);
  quad([ox1, eaveDrop, oz0], [ox0, eaveDrop, oz0], [ox0, 1, 0], [ox1, 1, 0], [0, ny, -nz], 0.84);
  quad([ox0, 1, 0.025], [ox1, 1, 0.025], [ox1, 1, -0.025], [ox0, 1, -0.025], [0, 1, 0], 0.90);
  // Underside eave soffit strips
  quad([ox1, eaveDrop, oz1], [ox0, eaveDrop, oz1], [x0, eave, z1], [x1, eave, z1], [0, -1, 0], 0.45);
  quad([ox0, eaveDrop, oz0], [ox1, eaveDrop, oz0], [x1, eave, z0], [x0, eave, z0], [0, -1, 0], 0.45);
  // Walls & gable ends
  quad([x0, 0, z1], [x1, 0, z1], [x1, eave, z1], [x0, eave, z1], [0, 0, 1], 1);
  quad([x1, 0, z0], [x0, 0, z0], [x0, eave, z0], [x1, eave, z0], [0, 0, -1], 1);
  quad([x1, 0, z1], [x1, 0, z0], [x1, eave, z0], [x1, eave, z1], [1, 0, 0], 1);
  quad([x0, 0, z0], [x0, 0, z1], [x0, eave, z1], [x0, eave, z0], [-1, 0, 0], 1);
  tri([x1, eave, z1], [x1, eave, z0], [x1, 1, 0], [1, 0, 0], 1);
  tri([x0, eave, z0], [x0, eave, z1], [x0, 1, 0], [-1, 0, 0], 1);
  return finish(pos, nor, col);
}

function finish(pos: number[], nor: number[], col: number[]): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(nor), 3));
  g.setAttribute('color', new BufferAttribute(new Float32Array(col), 3));
  g.computeBoundingSphere();
  return g;
}

export interface AirfieldZone {
  x: number;
  y: number;
  radiusM: number;
}

/** Buildings longer than this (metres) are fitted to the slope they stand on. */
const SLOPE_FIT_M = 24;

export interface DrawnGround {
  /** Spacing in metres of the heights the tile is drawn from close up, 0 = the simulation's own ground. */
  drawnSpacing(tileKey: number): number;
  /** Height the ground is drawn at, null = the simulation's own ground. */
  drawnHeight(x: number, y: number): number | null;
}

/** Visits points under a building `len` by `wid` metres at (x, y), its long side along (c, s): corners, sides and inside, some 10 m apart. */
export function forFootprint(x: number, y: number, c: number, s: number, len: number, wid: number, visit: (x: number, y: number) => void): void {
  const nu = Math.min(Math.max(Math.ceil(len / 10), 2), 16);
  const nv = Math.min(Math.max(Math.ceil(wid / 10), 2), 16);
  for (let i = 0; i <= nu; i++) {
    for (let j = 0; j <= nv; j++) {
      const u = i / nu - 0.5;
      const v = j / nv - 0.5;
      visit(x + c * len * u - s * wid * v, y + s * len * u + c * wid * v);
    }
  }
}

/**
 * Lowest wall and wall height of a building on uneven ground: down to the lowest ground, the roof at least half a building above the highest.
 * Heights further off than the building could stand on are ignored: they come from the coarse map while the fine one is still loading.
 */
export function fitToSlope(ground: number, height: number, around: readonly number[], len: number): { bottom: number; height: number } {
  let low = ground;
  let high = ground;
  for (const h of around) {
    if (!(Math.abs(h - ground) < len * 0.35)) continue;
    low = Math.min(low, h);
    high = Math.max(high, h);
  }
  const top = Math.max(ground + height, high + height * 0.5);
  return { bottom: low, height: top - low };
}

export class WorldBuildings {
  readonly group = new Group();
  /** Box and house, then the small parts of each. */
  private geometries: [BufferGeometry, BufferGeometry, BufferGeometry, BufferGeometry] = [
    withParts(buildingBoxGeometry(), []), withParts(buildingHouseGeometry(), []), withParts(null, BOX_PARTS), withParts(null, HOUSE_PARTS),
  ];
  private material: MeshStandardNodeMaterial;
  private nightUniform = uniform(0);
  private tilesByKey = new Map<number, BuildingTile>();
  private binned = new Map<number, Binned>();
  private colours: Float32Array;
  private triangles: [number, number];
  private visibleStats = { batches: 0, instances: 0, triangles: 0 };
  private readonly zones: readonly AirfieldZone[];
  /** 4 pre-allocated pools: `[nearBox, nearHouse, farBox, farHouse]` so distant cities skip CSM shadow rasterization. */
  private pools: [BuildingPool, BuildingPool, BuildingPool, BuildingPool];
  private shadowRangeM = 2500;
  private poolOriginX = Number.NaN;
  private poolOriginY = Number.NaN;

  /**
   * `airfield` (one zone or a list) marks the areas where the sim levels the ground around the runways: buildings there take their height from the sim,
   * so they sit on the flattened ground and not on the raw terrain.
   */
  constructor(private data: LoadedWorld, private sim: World, airfield?: AirfieldZone | readonly AirfieldZone[], private reach = 1, _weatherUniforms?: WeatherUniforms) {
    this.zones = airfield === undefined ? [] : Array.isArray(airfield) ? (airfield as readonly AirfieldZone[]) : [airfield as AirfieldZone];
    void _weatherUniforms;
    const nightU = this.nightUniform;
    this.material = new MeshStandardNodeMaterial({ roughness: 0.78, metalness: 0.08, envMapIntensity: 0.75 });
    const archColorTex = getEnvTexture('arch-atlas-color');
    const archDetailTex = getEnvTexture('arch-atlas-detail');
    const fallbackArchCol = new DataTexture(new Uint8Array([199, 199, 199, 255]), 1, 1, RGBAFormat, UnsignedByteType);
    fallbackArchCol.minFilter = LinearFilter;
    fallbackArchCol.magFilter = LinearFilter;
    fallbackArchCol.needsUpdate = true;
    const fallbackArchDet = new DataTexture(new Uint8Array([128, 128, 200, 255]), 1, 1, RGBAFormat, UnsignedByteType);
    fallbackArchDet.minFilter = LinearFilter;
    fallbackArchDet.magFilter = LinearFilter;
    fallbackArchDet.needsUpdate = true;
    const archColNode = texture(archColorTex ?? fallbackArchCol);
    const archDetNode = texture(archDetailTex ?? fallbackArchDet);
    const hasArch = archColorTex && archDetailTex ? 1.0 : 0.0;

    const bldMeta = attribute('aBldMeta', 'vec4');
    const bldXZ = attribute('aBldXZ', 'vec2');
    const part = attribute('aPart', 'vec4') as unknown as TslVal;
    const seedOf = (k: number): TslVal => fract(bldMeta.w.mul(k)) as unknown as TslVal;
    // Which parts this building has: chimneys on most houses, porches and dormers on some, plant only on big flat roofs, stair heads on tall blocks.
    const is = (id: number): TslVal => step(abs(part.w.sub(id)), 0.5) as unknown as TslVal;
    const small = step(bldMeta.x, 24.0).mul(step(6.5, bldMeta.x)).mul(step(5.0, bldMeta.z));
    const flatRoof = step(15.0, bldMeta.x).mul(step(9.0, bldMeta.z));
    const has = is(PART.body)
      .add(is(PART.chimney).mul(step(abs(positionGeometry.z), 0.01).mul(small).mul(step(seedOf(17.3), 0.7)).add(float(1).sub(step(abs(positionGeometry.z), 0.01)).mul(flatRoof).mul(step(9.0, bldMeta.y)))))
      .add(is(PART.porch).mul(small).mul(step(seedOf(31.7), 0.45)))
      .add(is(PART.dormer).mul(small).mul(step(5.5, bldMeta.y)).mul(step(seedOf(47.9), 0.35)))
      .add(is(PART.plant).mul(flatRoof));
    const bldUnit = mix(vec3(0, 0.3, 0), positionGeometry.add(part.xyz.div(bldMeta.xyz)), min(has, 1.0));
    const vPart = part.w.toVarying('vBldPart');
    const bldLocalM = positionGeometry.mul(bldMeta.xyz).add(part.xyz).toVarying('vBldLocalM');
    // Unscaled object-space normal keeps pitched roofs (~0.83) cleanly distinct from flat roofs (1.0) regardless of building width/height ratio.
    const bldNorm = normalGeometry.toVarying('vBldNorm');
    const bldY01 = positionGeometry.y.toVarying('vBldY01');
    // Rounded: carried from the corners to a pixel the number changes in its last digits, and the random picks below would turn that into speckles.
    const bldSeed = floor(bldMeta.w.toVarying('vBldSeed').mul(1024.0).add(0.5)).div(1024.0);
    const instCol = varyingProperty('vec3', 'vInstanceColor');

    const isRoof = smoothstep(0.30, 0.50, bldNorm.y);
    const isFlatRoof = smoothstep(0.92, 0.98, bldNorm.y);
    const isPitchedRoof = isRoof.mul(float(1.0).sub(isFlatRoof));
    const isWall = float(1.0).sub(smoothstep(0.25, 0.45, bldNorm.y));
    const isLarge = smoothstep(16.0, 26.0, max(bldMeta.x, bldMeta.z));
    const isTallBlock = smoothstep(7.5, 11.0, bldMeta.y);
    const geoShade = vertexColor().rgb;

    // Ground contact AO + concrete plinth + architectural stucco/concrete walls calibrated for 4.25 physical sunlight
    const wallAo = mix(0.46, 1.0, smoothstep(0.0, 0.34, bldY01));
    const wallU = abs(bldNorm.x).greaterThan(0.5).select(bldLocalM.z, bldLocalM.x);
    const wallV = bldLocalM.y;
    const isPlinth = float(1.0).sub(smoothstep(0.45, 0.85, wallV));
    const wallWeather = mix(0.88, 1.08, gnoise2Node(vec2(wallU.div(3.8).add(bldSeed.mul(13.0)), wallV.div(3.2))));
    const isBody = step(vPart, 0.5);
    // Foundation ground-splash damp/mud weathering (0..1.5 m) + eave drip darkening
    const groundSplash = float(1.0).sub(smoothstep(0.0, 1.5, wallV.add(wallWeather.sub(0.98).mul(1.8)))).mul(isWall).mul(isBody);
    const splashShade = float(1.0).sub(groundSplash.mul(0.28));
    const bldRel = positionWorld.sub(cameraPosition);
    const bldDist = length(bldRel);

    const archWallUv = vec2(wallU.add(bldSeed.mul(29.0)), wallV).div(6.0);
    const archRoofUv = bldLocalM.xz.add(vec2(bldSeed.mul(23.0), bldSeed.mul(37.0))).div(6.0);
    const archWallDx = dFdx(archWallUv).mul(0.46);
    const archWallDy = dFdy(archWallUv).mul(0.46);
    const archRoofDx = dFdx(archRoofUv).mul(0.46);
    const archRoofDy = dFdy(archRoofUv).mul(0.46);
    const sampleArchWall = (texNode: ReturnType<typeof texture>, qx: number, qy: number): TslVal =>
      texSampleGrad(texNode, vec2(qx * 0.5 + 0.02, qy * 0.5 + 0.02).add(fract(archWallUv).mul(0.46)), archWallDx, archWallDy);
    const sampleArchRoof = (texNode: ReturnType<typeof texture>, qx: number, qy: number): TslVal =>
      texSampleGrad(texNode, vec2(qx * 0.5 + 0.02, qy * 0.5 + 0.02).add(fract(archRoofUv).mul(0.46)), archRoofDx, archRoofDy);
    const archIronCol = sampleArchWall(archColNode, 0, 0).rgb;
    const archConcCol = sampleArchWall(archColNode, 1, 0).rgb;
    const archSidingCol = sampleArchWall(archColNode, 0, 1).rgb;
    const archRoofCol = sampleArchRoof(archColNode, 1, 1).rgb;
    const archRoofDet = sampleArchRoof(archDetNode, 1, 1);
    /** Picks from a list by this building's own number. */
    const pick = (list: ReadonlyArray<readonly [number, number, number]>, r: TslVal): TslVal => {
      let c: TslVal = vec3(...list[0]!) as unknown as TslVal;
      for (let i = 1; i < list.length; i++) c = mix(c, vec3(...list[i]!), step(i / list.length, r)) as unknown as TslVal;
      return c;
    };
    const own = (k: number): TslVal => fract(bldSeed.mul(k)) as unknown as TslVal;
    const floorJoint = smoothstep(0.90, 0.98, abs(sin(wallV.mul(Math.PI / 3.0)))).mul(0.07);
    // Icelandic houses: painted concrete or corrugated iron, mostly white and cream, some in clear colours, with white corner boards.
    const resWall = pick(HOUSE_WALLS, own(3.17));
    const comWall = pick(SHED_WALLS, own(5.71));
    const wallHalf = abs(bldNorm.x).greaterThan(0.5).select(bldMeta.z, bldMeta.x).mul(0.5);
    const isIron = step(own(11.3), 0.5).mul(isBody);
    const closeUp = float(1.0).sub(smoothstep(120.0, 420.0, bldDist));
    const ironRib = sin(wallU.mul(26.0)).mul(0.10).mul(closeUp).mul(max(isIron, isLarge.mul(step(0.4, own(7.9)))));
    const cornerBoard = step(wallHalf.sub(0.16), abs(wallU)).mul(isIron).mul(float(1.0).sub(isLarge));
    // Dark under the eaves of a house and under the coping of a flat roof.
    const underRoof = mix(1.0, 0.62, smoothstep(0.55, 0.0, bldMeta.y.mul(float(0.655)).sub(wallV).abs()).mul(step(bldY01, 0.66)));
    const ironAtlas = mix(vec3(1.0), clamp(archIronCol.div(vec3(0.579, 0.606, 0.614)), vec3(0.60), vec3(1.38)), hasArch);
    const sidingAtlas = mix(vec3(1.0), clamp(archSidingCol.div(vec3(0.667, 0.674, 0.637)), vec3(0.65), vec3(1.32)), hasArch);
    const concAtlas = mix(vec3(1.0), clamp(archConcCol.div(vec3(0.558, 0.554, 0.507)), vec3(0.60), vec3(1.35)), hasArch);
    const resAtlas = mix(sidingAtlas, ironAtlas, isIron);
    const wallCol = mix(mix(resWall.mul(resAtlas), vec3(0.40, 0.40, 0.385), cornerBoard), comWall.mul(concAtlas), isLarge)
      .mul(float(1.0).add(ironRib))
      .mul(underRoof)
      .mul(mix(1.0, 0.58, isPlinth))
      .mul(float(1.0).sub(floorJoint))
      .mul(wallWeather)
      .mul(splashShade)
      .mul(wallAo);

    // Pitched corrugated steel roofs: rich weathered Icelandic oxide-red, Nordic blue, slate, spruce green, galvanized grey
    const roofLuma = dot(instCol, vec3(0.299, 0.587, 0.114));
    const roofMuted = mix(vec3(roofLuma), instCol, 1.08).max(0.01).mul(0.50);
    const rib = sin(bldLocalM.x.mul(18.0)).mul(0.055).mul(isPitchedRoof);
    const roofAtlas = mix(vec3(1.0), clamp(archRoofCol.div(vec3(0.515, 0.540, 0.543)), vec3(0.60), vec3(1.38)).mul(mix(0.85, 1.08, archRoofDet.a)), hasArch);
    const pitchedRoofCol = roofMuted.mul(roofAtlas).mul(float(1.0).add(rib)).mul(mix(0.86, 1.06, gnoise2Node(bldLocalM.xz.div(4.5).add(bldSeed.mul(17.0)))));

    // Flat tar/EPDM/gravel decks with rooftop HVAC/skylight details inside recessed rim; concrete parapet rim above y = 0.975
    const roofCell = floor(bldLocalM.xz.div(5.5));
    const roofPatchHash = fract(sin(dot(roofCell.add(vec2(bldSeed.mul(41.0), bldSeed.mul(17.0))), vec2(127.1, 311.7))).mul(437.585));
    const tarBase = mix(vec3(0.075, 0.080, 0.085), vec3(0.115, 0.115, 0.110), fract(bldSeed.mul(7.3)));
    const hvacPatch = mix(tarBase, vec3(0.17, 0.18, 0.185), smoothstep(0.84, 0.94, roofPatchHash));
    const isParapet = smoothstep(0.972, 0.985, bldY01);
    const flatRoofCol = mix(hvacPatch.mul(roofAtlas), vec3(0.21, 0.22, 0.21), isParapet).mul(mix(0.90, 1.08, gnoise2Node(bldLocalM.xz.div(3.2))));

    // Architectural window bays strictly on walls below eave/parapet, avoiding blank warehouse facades on ~55% of large sheds
    const winUv = vec2(wallU.div(mix(2.3, 3.7, own(9.1))).add(0.5), wallV.sub(0.95).div(2.95));
    const winCell = floor(winUv);
    const winF = fract(winUv);
    const maxWinY = mix(float(0.58), float(0.88), isTallBlock);
    const allowWarehouseWin = float(1.0).sub(isLarge.mul(step(0.45, bldSeed)));
    const winZone = step(1.0, wallV).mul(step(bldY01, maxWinY)).mul(isWall).mul(allowWarehouseWin);
    const inFrame = isBody.mul(step(0.24, winF.x)).mul(step(winF.x, 0.76)).mul(step(0.22, winF.y)).mul(step(winF.y, 0.77)).mul(winZone);
    const inPane = isBody.mul(step(0.30, winF.x)).mul(step(winF.x, 0.70)).mul(step(0.28, winF.y)).mul(step(winF.y, 0.72)).mul(winZone);
    const winHash = fract(sin(dot(winCell.add(vec2(bldSeed.mul(53.0), bldSeed.mul(19.0))), vec2(127.1, 311.7))).mul(437.585));
    // One cell in five on the ground floor of a house is its door; big sheds have wide roller doors.
    const isDoorCell = step(0.8, fract(winHash.mul(7.7))).mul(step(winCell.y, 0.5)).mul(step(-0.5, winCell.y)).mul(float(1.0).sub(isLarge)).mul(isWall).mul(isBody);
    const door = isDoorCell.mul(step(0.32, winF.x)).mul(step(winF.x, 0.68)).mul(step(winF.y, 0.72)).mul(step(0.4, wallV));
    const gateU = fract(wallU.div(8.0).add(0.5));
    const gate = isLarge.mul(isWall).mul(isBody).mul(step(0.45, bldSeed)).mul(step(0.24, gateU)).mul(step(gateU, 0.76)).mul(step(wallV, 5.0)).mul(step(0.55, fract(sin(floor(wallU.div(8.0).add(0.5)).add(bldSeed.mul(91.0)).mul(57.3)).mul(437.585))));
    const winLit = inPane.mul(step(0.52, winHash)).mul(nightU);

    // Cold iron carries a little frost, so a dark roof is never a black hole at night.
    const frosted = mix(pitchedRoofCol, vec3(0.80, 0.86, 0.93), climateTslUniforms.roofSnow.min(1.0).mul(0.06));
    const facadeBase = mix(mix(wallCol, flatRoofCol, isFlatRoof), frosted, isPitchedRoof).mul(geoShade);
    const doorCol = pick(DOORS, fract(winHash.mul(13.1)) as unknown as TslVal);
    const gateCol = vec3(0.30, 0.31, 0.32).mul(float(1.0).sub(step(0.86, fract(wallV.mul(1.6))).mul(0.35)));
    const withFrame = mix(facadeBase, vec3(0.46, 0.455, 0.44), inFrame.mul(0.85));
    // Glass: dark inside, curtains in some, the top edge in the shade of the wall it is set into.
    const curtain = step(0.62, winHash).mul(step(0.12, abs(winF.x.sub(0.5)))).mul(0.8);
    const paneCol = mix(mix(vec3(0.020, 0.027, 0.036), vec3(0.055, 0.075, 0.095), winHash), vec3(0.26, 0.25, 0.23), curtain).mul(mix(1.0, 0.45, smoothstep(0.62, 0.72, winF.y)));
    const partCol = mix(facadeBase, pick(CHIMNEYS, own(23.9)), step(abs(vPart.sub(PART.chimney)), 0.5).mul(isWall));
    const withParts = mix(mix(mix(withFrame, partCol, float(1.0).sub(isBody)), doorCol, door), gateCol, gate);
    const withWinRgb = mix(withParts, paneCol, inPane.mul(float(1.0).sub(door)).mul(float(1.0).sub(gate)));
    const rainWet = clamp(wxTslUniforms.light.w, 0.0, 1.0);
    const roofDrift = gnoise2Node(bldLocalM.xz.div(4.2).add(vec2(bldSeed.mul(19.0), bldSeed.mul(7.0))));
    const roofSnowBias = mix(float(0.75), float(1.0), isFlatRoof).mul(mix(0.65, 1.0, roofDrift));
    // Iron roofs over heated rooms shed their snow: some are bare, some keep patches low down, some are still white. Flat roofs keep it all.
    // It slides off from the ridge down, in tongues a few metres wide, so what is left has a wavy edge across the roof, and one side often clears first.
    const tongue = (metres: number, k: number): TslVal => {
      const x = bldLocalM.x.div(metres).add(k);
      const f = fract(x);
      const at = (i: TslVal): TslVal => fract(sin(i.mul(12.9898).add(floor(bldSeed.mul(64.0)))).mul(437.585)) as unknown as TslVal;
      return mix(at(floor(x)), at(floor(x).add(1.0)), f.mul(f).mul(float(3.0).sub(f.mul(2.0)))).sub(0.5) as unknown as TslVal;
    };
    const side = step(0.0, bldNorm.z).sub(0.5).mul(own(29.3).sub(0.5));
    const keeps = own(19.7).mul(1.25).add(side.mul(0.7)).add(roofDrift.sub(0.5).mul(0.30)).add(tongue(2.6, 0).mul(0.16)).add(tongue(1.1, 40).mul(0.025)).add(float(0.83).sub(bldY01).mul(1.5));
    const pitchedSnow = smoothstep(0.56, 0.60, keeps.mul(climateTslUniforms.roofSnow.add(0.22)));
    const flatSnow = clamp(climateTslUniforms.roofSnow.mul(1.18).mul(roofSnowBias).sub(0.12), 0.0, 1.0);
    const roofSnowAmt = isRoof.mul(mix(flatSnow, pitchedSnow.mul(step(0.01, climateTslUniforms.roofSnow)), isPitchedRoof));
    const snowRoofCol = mix(vec3(0.72, 0.80, 0.90), vec3(0.90, 0.93, 0.97), roofDrift).mul(geoShade);
    const wettedRgb = withWinRgb.mul(mix(1.0, 0.78, rainWet.mul(float(0.25).add(isRoof.mul(0.55)))));
    const desiredRgb = mix(wettedRgb, snowRoofCol, roofSnowAmt);
    // Cancel automatic NodeMaterial vInstanceColor multiply so walls, flat roofs & muted pitched roofs render exact desired albedo
    this.material.colorNode = desiredRgb.div(max(instCol, vec3(0.02)));
    const baseRough = mix(
      mix(mix(float(0.84), float(0.48), isPitchedRoof).mul(mix(1.0, 1.80, isFlatRoof)), float(0.12), inPane),
      float(0.22),
      rainWet.mul(isRoof).mul(0.65),
    );
    this.material.roughnessNode = mix(baseRough, float(0.54), roofSnowAmt);
    this.material.metalnessNode = mix(mix(mix(float(0.04), float(0.36), isPitchedRoof), float(0.65), inPane), float(0.02), roofSnowAmt);
    const vOcRel = bldRel;
    const winDetailFade = float(1.0).sub(smoothstep(1200.0, 4200.0, bldDist));
    const winHorizonFade = float(1.0).sub(smoothstep(6500.0, 14000.0, bldDist));
    this.material.emissiveNode = vec3(1.15, 0.82, 0.42).mul(mix(winZone.mul(0.14).mul(nightU), winLit, winDetailFade).mul(winHorizonFade).mul(1.25));
    const trueY = positionWorld.y.add(planetCurvatureDropNode(positionWorld.xz));
    const groundSun = wxGroundSunVisNode(vec2(vOcRel.x, vOcRel.z.negate()), trueY);
    this.material.positionNode = applyPlanetCurvatureInstancedNode(bldUnit, bldXZ, bldMeta.y);
    this.material.receivedShadowNode = Fn(([s]: [TslVal]) => s.mul(mix(0.20, 1.0, groundSun))) as never;
    for (const t of data.buildings) this.tilesByKey.set(data.grid.key(t.tx, t.ty), t);
    const palette = data.grid.index.palette;
    this.colours = new Float32Array(palette.length * 3);
    palette.forEach((hex, i) => {
      const c = new Color(hex);
      this.colours.set([c.r, c.g, c.b], i * 3);
    });
    this.triangles = [this.geometries[0].getAttribute('position').count / 3, this.geometries[1].getAttribute('position').count / 3];
    this.pools = [
      this.createPool(0, 8192, true),
      this.createPool(1, 8192, true),
      this.createPool(0, 16384, false),
      this.createPool(1, 16384, false),
    ];
  }

  /** The ground as it is drawn close up (WorldTerrain): finer than the simulation's ground, and what a long building has to fit. */
  setDrawnGround(source: DrawnGround): void {
    this.drawn = source;
  }

  /** Set the CSM shadow distance limit so buildings beyond it move into the non-shadow-casting far pool. */
  setShadowRange(rangeM: number): void {
    const next = Math.max(0, rangeM);
    if (next === this.shadowRangeM) return;
    this.shadowRangeM = next;
    this.poolOriginX = Number.NaN;
  }

  private createPool(shape: Shape, cap: number, castShadow: boolean): BuildingPool {
    const metaAttr = new InstancedBufferAttribute(new Float32Array(cap * 4), 4);
    const worldXZAttr = new InstancedBufferAttribute(new Float32Array(cap * 2), 2);
    const shaped = (srcGeo: BufferGeometry): BufferGeometry => {
      const g = new BufferGeometry();
      for (const name of ['position', 'normal', 'color', 'aPart']) g.setAttribute(name, srcGeo.getAttribute(name));
      g.setAttribute('aBldMeta', metaAttr);
      g.setAttribute('aBldXZ', worldXZAttr);
      return g;
    };
    const geo = shaped(this.geometries[shape]!);
    const mesh = new InstancedMesh(geo, this.material, cap);
    mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    mesh.count = 0;
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.visible = false;
    let parts: InstancedMesh | null = null;
    if (castShadow) {
      parts = new InstancedMesh(shaped(this.geometries[shape + 2]!), this.material, 1);
      parts.instanceMatrix = mesh.instanceMatrix;
      parts.instanceColor = mesh.instanceColor;
      parts.count = 0;
      parts.receiveShadow = true;
      parts.frustumCulled = false;
      mesh.add(parts);
    }
    return { mesh, parts, geo, cap, metaAttr, worldXZAttr };
  }

  private ensurePoolCap(poolIdx: number, shape: Shape, needed: number): BuildingPool {
    const cur = this.pools[poolIdx]!;
    if (needed <= cur.cap) return cur;
    this.group.remove(cur.mesh);
    cur.geo.dispose();
    cur.parts?.geometry.dispose();
    cur.mesh.dispose();
    const next = this.createPool(shape, Math.max(cur.cap * 2, needed), poolIdx < 2);
    this.pools[poolIdx] = next;
    return next;
  }

  get totalBuildings(): number {
    let n = 0;
    for (const t of this.data.buildings) n += t.n;
    return n;
  }

  /** Sort one tile's buildings into batches. Cheap (a few thousand buildings a millisecond), done once per tile while it is in range. */
  private bin(key: number, tile: BuildingTile): Binned {
    const g = this.data.grid;
    const west = g.west(tile.tx);
    const north = g.north(tile.ty);
    const lists = new Map<number, number[]>();
    for (let i = 0; i < tile.n; i++) {
      const f = tile.f[i]!;
      const cls = buildingClassOf(f);
      const shape: Shape = cls >= 2 && buildingIsPitched(f) ? 1 : 0;
      const cell = BUILDING_CELL_M[cls]!;
      const per = g.tileM / cell;
      const ci = Math.min(per - 1, Math.floor((tile.x[i]! * 0.2) / cell));
      const cj = Math.min(per - 1, Math.floor((tile.y[i]! * 0.2) / cell));
      const id = ((cls * 8 + cj) * 8 + ci) * 2 + shape;
      let list = lists.get(id);
      if (!list) lists.set(id, (list = []));
      list.push(i);
    }
    const batches: Batch[] = [];
    for (const [id, ids] of lists) {
      const shape = (id & 1) as Shape;
      const ci = (id >> 1) & 7;
      const cj = (id >> 4) & 7;
      const cls = id >> 7;
      const cell = BUILDING_CELL_M[cls]!;
      batches.push({
        tile, cls, shape,
        cx: west + (ci + 0.5) * cell,
        cy: north - (cj + 0.5) * cell,
        half: cell / 2,
        ids: Uint32Array.from(ids),
        data: null,
        visible: false,
        shadowTier: 1,
        long: ids.some((i) => tile.l[i]! * 0.25 > SLOPE_FIT_M),
        spacing: 0,
      });
    }
    const entry = { tile, batches };
    this.binned.set(key, entry);
    return entry;
  }

  private drawn: DrawnGround | null = null;

  private fillData(batch: Batch): BuildingBatchData {
    const { tile, ids } = batch;
    const g = this.data.grid;
    const west = g.west(tile.tx);
    const north = g.north(tile.ty);
    const hOffset = g.index.hOffset;
    const hStep = g.index.hStep;
    const n = ids.length;
    const matrices = new Float32Array(n * 16);
    const colors = new Float32Array(n * 3);
    const meta = new Float32Array(n * 4);
    const worldXZ = new Float32Array(n * 2);
    const zones = this.zones;
    batch.spacing = batch.long ? this.drawn?.drawnSpacing(g.key(tile.tx, tile.ty)) ?? 0 : 0;
    for (let k = 0; k < n; k++) {
      const i = ids[k]!;
      const x = west + tile.x[i]! * 0.2;
      const y = north - tile.y[i]! * 0.2;
      let ground = tile.z[i]! * hStep - hOffset;
      let levelled = false;
      for (const zone of zones) {
        if (Math.abs(x - zone.x) < zone.radiusM && Math.abs(y - zone.y) < zone.radiusM && Math.hypot(x - zone.x, y - zone.y) < zone.radiusM) {
          ground = this.sim.groundHeight(x, y);
          levelled = true;
          break;
        }
      }
      const theta = (tile.a[i]! / 256) * Math.PI;
      const c = Math.cos(theta);
      const s = Math.sin(theta);
      const len = tile.l[i]! * 0.25;
      const wid = tile.w[i]! * 0.25;
      let height = tile.h[i]! * 0.5;
      if (len > SLOPE_FIT_M && !levelled) {
        const around: number[] = [];
        forFootprint(x, y, c, s, len, wid, (px, py) => around.push(this.drawn?.drawnHeight(px, py) ?? this.sim.groundHeight(px, py)));
        const fit = fitToSlope(ground, height, around, len);
        ground = fit.bottom;
        height = fit.height;
      }
      const hh = height + 1; // one metre of foundation below the ground, so a building on a slope has no gap under it
      const o = k * 16;
      // Rotation about the vertical axis. World y (north) is -z in three, so the long side points along (cos, 0, -sin).
      matrices[o] = c * len; matrices[o + 1] = 0; matrices[o + 2] = -s * len; matrices[o + 3] = 0;
      matrices[o + 4] = 0; matrices[o + 5] = hh; matrices[o + 6] = 0; matrices[o + 7] = 0;
      matrices[o + 8] = s * wid; matrices[o + 9] = 0; matrices[o + 10] = c * wid; matrices[o + 11] = 0;
      matrices[o + 12] = x; matrices[o + 13] = ground - 1; matrices[o + 14] = -y; matrices[o + 15] = 1;
      const seedRaw = Math.sin((x - batch.cx) * 12.9898 - (y - batch.cy) * 78.233) * 43758.5453;
      meta[k * 4] = len;
      meta[k * 4 + 1] = hh;
      meta[k * 4 + 2] = wid;
      meta[k * 4 + 3] = seedRaw - Math.floor(seedRaw);
      worldXZ[k * 2] = x;
      worldXZ[k * 2 + 1] = -y;
      const p = tile.c[i]! * 3;
      colors[k * 3] = Math.max(0.04, this.colours[p]!);
      colors[k * 3 + 1] = Math.max(0.04, this.colours[p + 1]!);
      colors[k * 3 + 2] = Math.max(0.04, this.colours[p + 2]!);
    }
    return { count: n, matrices, colors, meta, worldXZ };
  }

  private drop(batch: Batch): void {
    batch.data = null;
    batch.visible = false;
  }

  private rebuildPools(ox: number, oy: number, dirtyMask: number): void {
    const counts: [number, number, number, number] = [0, 0, 0, 0];
    for (const entry of this.binned.values()) {
      for (const b of entry.batches) {
        if (b.visible && b.data) counts[b.shadowTier * 2 + b.shape]! += b.data.count;
      }
    }
    for (let poolIdx = 0; poolIdx < 4; poolIdx++) {
      if ((dirtyMask & (1 << poolIdx)) === 0) continue;
      const shape = (poolIdx & 1) as Shape;
      const tier = (poolIdx >> 1) as 0 | 1;
      const total = counts[poolIdx]!;
      const pool = this.ensurePoolCap(poolIdx, shape, total);
      const dstMat = pool.mesh.instanceMatrix.array as Float32Array;
      const dstCol = pool.mesh.instanceColor!.array as Float32Array;
      const dstMeta = pool.metaAttr.array as Float32Array;
      const dstXZ = pool.worldXZAttr.array as Float32Array;
      let off = 0;
      if (total > 0) {
        for (const entry of this.binned.values()) {
          for (const b of entry.batches) {
            if (!b.visible || !b.data || b.shape !== shape || b.shadowTier !== tier) continue;
            const d = b.data;
            dstMat.set(d.matrices, off * 16);
            for (let i = 0; i < d.count; i++) {
              const base = (off + i) * 16;
              dstMat[base + 12]! -= ox;
              dstMat[base + 14]! += oy;
            }
            dstCol.set(d.colors, off * 3);
            dstMeta.set(d.meta, off * 4);
            dstXZ.set(d.worldXZ, off * 2);
            off += d.count;
          }
        }
        pool.mesh.instanceMatrix.needsUpdate = true;
        pool.mesh.instanceColor!.needsUpdate = true;
        pool.metaAttr.needsUpdate = true;
        pool.worldXZAttr.needsUpdate = true;
      }
      pool.mesh.position.set(ox, 0, -oy);
      pool.mesh.count = total;
      if (pool.parts) pool.parts.count = total;
      pool.mesh.visible = total > 0;
      if (total > 0) {
        if (pool.mesh.parent !== this.group) this.group.add(pool.mesh);
      } else if (pool.mesh.parent === this.group) {
        this.group.remove(pool.mesh);
      }
    }
  }

  /**
   * Call every frame with the camera position (three axes). At most `maxNew` batches and `maxBin` unbinned tiles are built per call
   * within `budgetMs` ms, sorted nearest-first, split between CSM shadow-casting near pools and non-shadow far pools, and horizontally culled.
   */
  update(camera: { x: number; z: number }, maxNew = 8, maxBin = 2, camFwd?: { x: number; z: number }, budgetMs = 2.5, sunDir?: { x: number; z: number }): void {
    const tStart = maxNew < 500 && typeof performance !== 'undefined' ? performance.now() : 0;
    const cx = camera.x;
    const cy = -camera.z;
    // Light up Icelandic building windows softly as dawn/dusk/night falls!
    this.nightUniform.value = Math.max(0, Math.min(1, (0.78 - SKY_LIGHT.day) / 0.60));
    const g = this.data.grid;
    const reach = BUILDING_RANGE_M[0]! * this.reach;
    const sector = camFwd ? quantizeHeadingSector(camFwd.x, -camFwd.z) : null;

    let dirtyMask = 0;
    if (!Number.isFinite(this.poolOriginX) || Math.abs(cx - this.poolOriginX) > 10000 || Math.abs(cy - this.poolOriginY) > 10000) {
      this.poolOriginX = Math.round(cx / 10000) * 10000;
      this.poolOriginY = Math.round(cy / 10000) * 10000;
      dirtyMask = 0b1111;
    }

    // Collect unbinned tiles in range (nearest-first) and forget tiles well out of range.
    const toBin: Array<{ key: number; tile: BuildingTile; d: number }> = [];
    for (const [key, tile] of this.tilesByKey) {
      const d = g.distanceToTile(tile.tx, tile.ty, cx, cy);
      const entry = this.binned.get(key);
      if (d < reach) {
        if (!entry) toBin.push({ key, tile, d });
      } else if (entry && d > reach * 1.6) {
        for (const b of entry.batches) {
          if (b.visible) dirtyMask |= 1 << (b.shadowTier * 2 + b.shape);
          this.drop(b);
        }
        this.binned.delete(key);
      }
    }
    toBin.sort((a, b) => a.d - b.d);
    for (let k = 0; k < toBin.length && k < maxBin; k++) {
      this.bin(toBin[k]!.key, toBin[k]!.tile);
      if (tStart > 0 && performance.now() - tStart > budgetMs) break;
    }

    const wanted: Array<{ batch: Batch; d: number; tier: 0 | 1 }> = [];
    let batches = 0;
    let instances = 0;
    let triangles = 0;
    let refits = 0;
    for (const entry of this.binned.values()) {
      for (const b of entry.batches) {
        const dxRaw = b.cx - cx;
        const dyRaw = b.cy - cy;
        const dx = Math.max(Math.abs(dxRaw) - b.half, 0);
        const dy = Math.max(Math.abs(dyRaw) - b.half, 0);
        const d = Math.hypot(dx, dy);
        const inRange = buildingBatchVisible(b.cls, d, b.visible, this.reach);
        if (!inRange) {
          if (b.visible) {
            dirtyMask |= 1 << (b.shadowTier * 2 + b.shape);
            b.visible = false;
          }
          if (b.data && buildingBatchShouldRelease(b.cls, d, this.reach)) this.drop(b);
          continue;
        }
        const radiusM = b.half * 1.42;
        const inView = sector ? isBatchInViewSector(dxRaw, dyRaw, radiusM, sector.fwdE, sector.fwdN, 450) : true;
        if (!inView) {
          if (b.visible) {
            dirtyMask |= 1 << (b.shadowTier * 2 + b.shape);
            b.visible = false;
          }
          continue;
        }
        const inShadowCone = sector && sunDir
          ? isShadowBatchInView(dxRaw, dyRaw, radiusM, sector.fwdE, sector.fwdN, sunDir.x, -sunDir.z, 350)
          : true;
        const nextTier: 0 | 1 = this.shadowRangeM <= 0 || !inShadowCone
          ? 1
          : b.shadowTier === 0
            ? (d <= this.shadowRangeM + 250 ? 0 : 1)
            : (d <= this.shadowRangeM ? 0 : 1);
        if (!b.data) {
          wanted.push({ batch: b, d, tier: nextTier });
          continue;
        }
        if (b.long && this.drawn && refits < 4) {
          const spacing = this.drawn.drawnSpacing(g.key(b.tile.tx, b.tile.ty));
          if (spacing !== 0 && spacing !== b.spacing) {
            b.data = this.fillData(b);
            refits++;
            if (b.visible) dirtyMask |= 1 << (b.shadowTier * 2 + b.shape);
          }
        }
        if (b.visible && b.shadowTier !== nextTier) {
          dirtyMask |= 1 << (b.shadowTier * 2 + b.shape);
          b.shadowTier = nextTier;
          dirtyMask |= 1 << (nextTier * 2 + b.shape);
        } else if (!b.visible) {
          b.shadowTier = nextTier;
          b.visible = true;
          dirtyMask |= 1 << (nextTier * 2 + b.shape);
        }
        batches++;
        instances += b.ids.length;
        triangles += b.ids.length * this.triangles[b.shape];
      }
    }
    wanted.sort((a, b) => a.d - b.d);
    for (let k = 0; k < wanted.length && k < maxNew; k++) {
      if (tStart > 0 && k > 0 && performance.now() - tStart > budgetMs) break;
      const w = wanted[k]!;
      const b = w.batch;
      b.data = this.fillData(b);
      b.shadowTier = w.tier;
      b.visible = true;
      dirtyMask |= 1 << (b.shadowTier * 2 + b.shape);
      batches++;
      instances += b.ids.length;
      triangles += b.ids.length * this.triangles[b.shape];
    }
    if (dirtyMask !== 0) this.rebuildPools(this.poolOriginX, this.poolOriginY, dirtyMask);
    this.visibleStats = { batches, instances, triangles };
  }

  /** Builds everything in range of a point at once. Used before the first frame so cities are never half-missing. */
  prime(x: number, y: number): void {
    const camera = { x, z: -y };
    const needTiles = this.countInRange(x, y);
    for (let pass = 0; pass < 80; pass++) {
      this.update(camera, 1000, 64);
      if (this.binned.size >= needTiles) break;
    }
    this.update(camera, 1000, 64);
  }

  private countInRange(x: number, y: number): number {
    const g = this.data.grid;
    let n = 0;
    for (const t of this.tilesByKey.values()) if (g.distanceToTile(t.tx, t.ty, x, y) < BUILDING_RANGE_M[0]! * this.reach) n++;
    return n;
  }

  stats(): BuildingStats {
    let batches = 0;
    for (const e of this.binned.values()) batches += e.batches.length;
    return {
      tilesBinned: this.binned.size,
      batches,
      batchesVisible: this.visibleStats.batches,
      instancesVisible: this.visibleStats.instances,
      trianglesVisible: this.visibleStats.triangles,
    };
  }
}

