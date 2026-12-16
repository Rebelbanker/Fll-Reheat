import {
  BufferAttribute, BufferGeometry, Color, Group, InstancedBufferAttribute, InstancedMesh,
} from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import {
  abs, attribute, cameraPosition, clamp, dot, float, floor, Fn, fract, length, max, mix, normalGeometry, positionGeometry, positionLocal, positionWorld,
  sin, smoothstep, step, uniform, varyingProperty, vec2, vec3, vertexColor,
} from 'three/tsl';
import type { World } from '../sim';
import type { BuildingTile } from '../world/buildingData';
import { isBatchInViewSector, isShadowBatchInView, quantizeHeadingSector } from '../world/frustumCull';
import {
  BUILDING_CELL_M, BUILDING_RANGE_M, buildingBatchShouldRelease, buildingBatchVisible, buildingClassOf, buildingIsPitched,
} from '../world/lod';
import type { LoadedWorld } from '../world/loadWorld';
import { SKY_LIGHT } from './sky';
import { applyPlanetCurvatureInstancedNode, planetCurvatureDropNode } from './tsl/atmosphereNodes';
import { gnoise2Node, type TslVal } from './tsl/noiseNodes';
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
}

interface BuildingPool {
  mesh: InstancedMesh;
  geo: BufferGeometry;
  cap: number;
  metaAttr: InstancedBufferAttribute;
  worldXZAttr: InstancedBufferAttribute;
}

interface Binned {
  tile: BuildingTile;
  batches: Batch[];
}

export interface BuildingStats {
  tilesBinned: number;
  batches: number;
  batchesVisible: number;
  instancesVisible: number;
  trianglesVisible: number;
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

export class WorldBuildings {
  readonly group = new Group();
  private geometries: [BufferGeometry, BufferGeometry] = [buildingBoxGeometry(), buildingHouseGeometry()];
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

    const bldMeta = attribute('aBldMeta', 'vec4');
    const bldXZ = attribute('aBldXZ', 'vec2');
    const bldLocalM = positionGeometry.mul(bldMeta.xyz).toVarying('vBldLocalM');
    // Unscaled object-space normal keeps pitched roofs (~0.83) cleanly distinct from flat roofs (1.0) regardless of building width/height ratio.
    const bldNorm = normalGeometry.toVarying('vBldNorm');
    const bldY01 = positionGeometry.y.toVarying('vBldY01');
    const bldSeed = bldMeta.w.toVarying('vBldSeed');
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
    const floorJoint = smoothstep(0.90, 0.98, abs(sin(wallV.mul(Math.PI / 3.0)))).mul(0.07);
    const resWall = mix(
      mix(vec3(0.22, 0.21, 0.195), vec3(0.18, 0.19, 0.195), smoothstep(0.15, 0.40, bldSeed)),
      mix(vec3(0.20, 0.185, 0.16), mix(vec3(0.12, 0.13, 0.14), vec3(0.16, 0.13, 0.105), smoothstep(0.80, 0.95, bldSeed)), smoothstep(0.60, 0.80, bldSeed)),
      smoothstep(0.40, 0.60, bldSeed),
    );
    const comWall = mix(
      mix(vec3(0.15, 0.16, 0.17), vec3(0.195, 0.195, 0.205), smoothstep(0.25, 0.60, bldSeed)),
      vec3(0.09, 0.10, 0.115),
      smoothstep(0.68, 0.86, bldSeed),
    );
    const wallCol = mix(resWall, comWall, isLarge)
      .mul(mix(1.0, 0.58, isPlinth))
      .mul(float(1.0).sub(floorJoint))
      .mul(wallWeather)
      .mul(wallAo);

    // Pitched corrugated steel roofs: rich weathered Icelandic oxide-red, Nordic blue, slate, spruce green, galvanized grey
    const roofLuma = dot(instCol, vec3(0.299, 0.587, 0.114));
    const roofMuted = mix(vec3(roofLuma), instCol, 0.68).mul(0.44);
    const rib = sin(bldLocalM.x.mul(18.0)).mul(0.055).mul(isPitchedRoof);
    const pitchedRoofCol = roofMuted.mul(float(1.0).add(rib)).mul(mix(0.86, 1.06, gnoise2Node(bldLocalM.xz.div(4.5).add(bldSeed.mul(17.0)))));

    // Flat tar/EPDM/gravel decks with rooftop HVAC/skylight details inside recessed rim; concrete parapet rim above y = 0.975
    const roofCell = floor(bldLocalM.xz.div(5.5));
    const roofPatchHash = fract(sin(dot(roofCell.add(vec2(bldSeed.mul(41.0), bldSeed.mul(17.0))), vec2(127.1, 311.7))).mul(43758.5453));
    const tarBase = mix(vec3(0.075, 0.080, 0.085), vec3(0.115, 0.115, 0.110), fract(bldSeed.mul(7.3)));
    const hvacPatch = mix(tarBase, vec3(0.17, 0.18, 0.185), smoothstep(0.84, 0.94, roofPatchHash));
    const isParapet = smoothstep(0.972, 0.985, bldY01);
    const flatRoofCol = mix(hvacPatch, vec3(0.21, 0.22, 0.21), isParapet).mul(mix(0.90, 1.08, gnoise2Node(bldLocalM.xz.div(3.2))));

    // Architectural window bays strictly on walls below eave/parapet, avoiding blank warehouse facades on ~55% of large sheds
    const winUv = vec2(wallU.div(2.75), wallV.sub(0.95).div(2.95));
    const winCell = floor(winUv);
    const winF = fract(winUv);
    const maxWinY = mix(float(0.58), float(0.88), isTallBlock);
    const allowWarehouseWin = float(1.0).sub(isLarge.mul(step(0.45, bldSeed)));
    const winZone = step(1.0, wallV).mul(step(bldY01, maxWinY)).mul(isWall).mul(allowWarehouseWin);
    const inFrame = step(0.24, winF.x).mul(step(winF.x, 0.76)).mul(step(0.22, winF.y)).mul(step(winF.y, 0.77)).mul(winZone);
    const inPane = step(0.30, winF.x).mul(step(winF.x, 0.70)).mul(step(0.28, winF.y)).mul(step(winF.y, 0.72)).mul(winZone);
    const winHash = fract(sin(dot(winCell.add(vec2(bldSeed.mul(53.0), bldSeed.mul(19.0))), vec2(127.1, 311.7))).mul(43758.5453));
    const winLit = inPane.mul(step(0.52, winHash)).mul(nightU);

    const facadeBase = mix(mix(wallCol, flatRoofCol, isFlatRoof), pitchedRoofCol, isPitchedRoof).mul(geoShade);
    const withFrame = mix(facadeBase, vec3(0.72, 0.71, 0.68), inFrame.mul(0.85));
    const paneCol = mix(vec3(0.08, 0.11, 0.15), vec3(0.11, 0.16, 0.21), winHash);
    const withWinRgb = mix(withFrame, paneCol, inPane);
    const rainWet = clamp(wxTslUniforms.light.w, 0.0, 1.0);
    const desiredRgb = withWinRgb.mul(mix(1.0, 0.78, rainWet.mul(float(0.25).add(isRoof.mul(0.55)))));
    // Cancel automatic NodeMaterial vInstanceColor multiply so walls, flat roofs & muted pitched roofs render exact desired albedo
    this.material.colorNode = desiredRgb.div(max(instCol, vec3(0.02)));
    this.material.roughnessNode = mix(
      mix(mix(float(0.84), float(0.48), isPitchedRoof).mul(mix(1.0, 1.80, isFlatRoof)), float(0.12), inPane),
      float(0.22),
      rainWet.mul(isRoof).mul(0.65),
    );
    this.material.metalnessNode = mix(mix(float(0.04), float(0.36), isPitchedRoof), float(0.65), inPane);
    const vOcRel = positionWorld.sub(cameraPosition);
    const bldDist = length(vOcRel);
    const winDetailFade = float(1.0).sub(smoothstep(1200.0, 4200.0, bldDist));
    const winHorizonFade = float(1.0).sub(smoothstep(6500.0, 14000.0, bldDist));
    this.material.emissiveNode = vec3(1.15, 0.82, 0.42).mul(mix(winZone.mul(0.14).mul(nightU), winLit, winDetailFade).mul(winHorizonFade).mul(1.25));
    const trueY = positionWorld.y.add(planetCurvatureDropNode(positionWorld.xz));
    const groundSun = wxGroundSunVisNode(vec2(vOcRel.x, vOcRel.z.negate()), trueY);
    this.material.positionNode = applyPlanetCurvatureInstancedNode(positionLocal, bldXZ, bldMeta.y);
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

  /** Set the CSM shadow distance limit so buildings beyond it move into the non-shadow-casting far pool. */
  setShadowRange(rangeM: number): void {
    const next = Math.max(0, rangeM);
    if (next === this.shadowRangeM) return;
    this.shadowRangeM = next;
    this.poolOriginX = Number.NaN;
  }

  private createPool(shape: Shape, cap: number, castShadow: boolean): BuildingPool {
    const srcGeo = this.geometries[shape];
    const geo = new BufferGeometry();
    geo.setAttribute('position', srcGeo.getAttribute('position'));
    geo.setAttribute('normal', srcGeo.getAttribute('normal'));
    geo.setAttribute('color', srcGeo.getAttribute('color'));
    const metaAttr = new InstancedBufferAttribute(new Float32Array(cap * 4), 4);
    const worldXZAttr = new InstancedBufferAttribute(new Float32Array(cap * 2), 2);
    geo.setAttribute('aBldMeta', metaAttr);
    geo.setAttribute('aBldXZ', worldXZAttr);
    const mesh = new InstancedMesh(geo, this.material, cap);
    mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    mesh.count = 0;
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.visible = false;
    return { mesh, geo, cap, metaAttr, worldXZAttr };
  }

  private ensurePoolCap(poolIdx: number, shape: Shape, needed: number): BuildingPool {
    const cur = this.pools[poolIdx]!;
    if (needed <= cur.cap) return cur;
    this.group.remove(cur.mesh);
    cur.geo.dispose();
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
      });
    }
    const entry = { tile, batches };
    this.binned.set(key, entry);
    return entry;
  }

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
    for (let k = 0; k < n; k++) {
      const i = ids[k]!;
      const x = west + tile.x[i]! * 0.2;
      const y = north - tile.y[i]! * 0.2;
      let ground = tile.z[i]! * hStep - hOffset;
      for (const zone of zones) {
        if (Math.abs(x - zone.x) < zone.radiusM && Math.abs(y - zone.y) < zone.radiusM && Math.hypot(x - zone.x, y - zone.y) < zone.radiusM) {
          ground = this.sim.groundHeight(x, y);
          break;
        }
      }
      const theta = (tile.a[i]! / 256) * Math.PI;
      const c = Math.cos(theta);
      const s = Math.sin(theta);
      const len = tile.l[i]! * 0.25;
      const wid = tile.w[i]! * 0.25;
      const hh = tile.h[i]! * 0.5 + 1; // one metre of foundation below the ground, so a building on a slope has no gap under it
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

