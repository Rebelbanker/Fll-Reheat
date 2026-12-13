import {
  BufferAttribute, BufferGeometry, Color, Group, InstancedBufferAttribute, InstancedMesh,
} from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import {
  abs, attribute, cameraPosition, clamp, dot, float, floor, Fn, fract, max, mix, normalLocal, positionGeometry, positionWorld,
  sin, smoothstep, step, uniform, vec2, vec3, vertexColor,
} from 'three/tsl';
import type { World } from '../sim';
import type { BuildingTile } from '../world/buildingData';
import {
  BUILDING_CELL_M, BUILDING_RANGE_M, buildingBatchShouldRelease, buildingBatchVisible, buildingClassOf, buildingIsPitched,
} from '../world/lod';
import type { LoadedWorld } from '../world/loadWorld';
import { SKY_LIGHT } from './sky';
import type { TslVal } from './tsl/noiseNodes';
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
}

interface BuildingPool {
  mesh: InstancedMesh;
  geo: BufferGeometry;
  cap: number;
  metaAttr: InstancedBufferAttribute;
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

/** A unit box standing on y = 0, long side along x. The roof is a little lighter than the walls, so footprints read from above. */
function boxGeometry(): BufferGeometry {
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
  quad([x0, 1, z1], [x1, 1, z1], [x1, 1, z0], [x0, 1, z0], [0, 1, 0], 1.12); // roof
  quad([x0, 0, z1], [x1, 0, z1], [x1, 1, z1], [x0, 1, z1], [0, 0, 1], 1); // +z wall
  quad([x1, 0, z0], [x0, 0, z0], [x0, 1, z0], [x1, 1, z0], [0, 0, -1], 1); // -z wall
  quad([x1, 0, z1], [x1, 0, z0], [x1, 1, z0], [x1, 1, z1], [1, 0, 0], 1); // +x wall
  quad([x0, 0, z0], [x0, 0, z1], [x0, 1, z1], [x0, 1, z0], [-1, 0, 0], 1); // -x wall
  return finish(pos, nor, col);
}

/** A unit house: walls up to 70 % of the height, then a roof rising to a ridge along x. */
function houseGeometry(): BufferGeometry {
  const pos: number[] = [];
  const nor: number[] = [];
  const col: number[] = [];
  const eave = 0.7;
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
  // Roof slopes: rise 0.3 over half a unit of width, so the normal leans by atan(0.3 / 0.5).
  const k = Math.hypot(0.3, 0.5);
  const ny = 0.5 / k;
  const nz = 0.3 / k;
  quad([x0, eave, z1], [x1, eave, z1], [x1, 1, 0], [x0, 1, 0], [0, ny, nz], 0.78);
  quad([x1, eave, z0], [x0, eave, z0], [x0, 1, 0], [x1, 1, 0], [0, ny, -nz], 0.78);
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
  private geometries: [BufferGeometry, BufferGeometry] = [boxGeometry(), houseGeometry()];
  private material: MeshStandardNodeMaterial;
  private nightUniform = uniform(0);
  private tilesByKey = new Map<number, BuildingTile>();
  private binned = new Map<number, Binned>();
  private colours: Float32Array;
  private triangles: [number, number];
  private visibleStats = { batches: 0, instances: 0, triangles: 0 };
  private readonly zones: readonly AirfieldZone[];
  private pools: [BuildingPool, BuildingPool];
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
    this.material = new MeshStandardNodeMaterial({ roughness: 0.72, metalness: 0.12, envMapIntensity: 0.9 });

    const bldMeta = attribute('aBldMeta', 'vec4');
    const bldLocalM = positionGeometry.mul(bldMeta.xyz).toVarying('vBldLocalM');
    const bldNorm = normalLocal.toVarying('vBldNorm');
    const bldY01 = positionGeometry.y.toVarying('vBldY01');
    const bldSeed = bldMeta.w.toVarying('vBldSeed');

    const isRoof = smoothstep(0.35, 0.55, bldNorm.y);
    const wallAo = mix(0.68, 1.0, smoothstep(0.0, 0.28, bldY01));
    const wallU = abs(bldNorm.x).greaterThan(0.5).select(bldLocalM.z, bldLocalM.x);
    const wallV = bldLocalM.y;
    const winUv = vec2(wallU.div(3.2), wallV.sub(0.85).div(3.0));
    const winCell = floor(winUv);
    const winF = fract(winUv);
    const inWin = step(0.22, winF.x)
      .mul(step(winF.x, 0.78))
      .mul(step(0.26, winF.y))
      .mul(step(winF.y, 0.78))
      .mul(step(0.9, wallV))
      .mul(step(bldY01, 0.88))
      .mul(float(1.0).sub(isRoof));
    const winHash = fract(sin(dot(winCell.add(vec2(bldSeed.mul(53.0), bldSeed.mul(19.0))), vec2(127.1, 311.7))).mul(43758.5453));
    const winLit = inWin.mul(step(0.52, winHash)).mul(nightU);
    const rib = sin(bldLocalM.x.add(bldLocalM.z).mul(10.5)).mul(0.045).mul(isRoof);

    const baseRgb = vertexColor().rgb;
    const facadeRgb = mix(baseRgb.mul(wallAo), baseRgb.mul(float(1.0).add(rib)), isRoof);
    const withWinRgb = mix(facadeRgb, vec3(0.08, 0.13, 0.19), inWin.mul(0.88));
    const rainWet = clamp(wxTslUniforms.light.w, 0.0, 1.0);
    this.material.colorNode = withWinRgb.mul(mix(1.0, 0.80, rainWet.mul(float(0.25).add(isRoof.mul(0.55)))));
    this.material.roughnessNode = mix(
      mix(mix(float(0.72), float(0.42), isRoof), float(0.11), inWin),
      float(0.20),
      rainWet.mul(isRoof).mul(0.65),
    );
    this.material.metalnessNode = mix(mix(float(0.12), float(0.36), isRoof), float(0.75), inWin);
    this.material.emissiveNode = vec3(1.15, 0.82, 0.42).mul(winLit.mul(1.35));
    const vOcRel = positionWorld.sub(cameraPosition);
    const groundSun = wxGroundSunVisNode(vec2(vOcRel.x, vOcRel.z.negate()), positionWorld.y);
    this.material.receivedShadowNode = Fn(([s]: [TslVal]) => s.mul(mix(0.20, 1.0, groundSun))) as never;
    for (const t of data.buildings) this.tilesByKey.set(data.grid.key(t.tx, t.ty), t);
    const palette = data.grid.index.palette;
    this.colours = new Float32Array(palette.length * 3);
    palette.forEach((hex, i) => {
      const c = new Color(hex);
      this.colours.set([c.r, c.g, c.b], i * 3);
    });
    this.triangles = [this.geometries[0].getAttribute('position').count / 3, this.geometries[1].getAttribute('position').count / 3];
    this.pools = [this.createPool(0, 16384), this.createPool(1, 16384)];
  }

  private createPool(shape: Shape, cap: number): BuildingPool {
    const srcGeo = this.geometries[shape];
    const geo = new BufferGeometry();
    geo.setAttribute('position', srcGeo.getAttribute('position'));
    geo.setAttribute('normal', srcGeo.getAttribute('normal'));
    geo.setAttribute('color', srcGeo.getAttribute('color'));
    const metaAttr = new InstancedBufferAttribute(new Float32Array(cap * 4), 4);
    geo.setAttribute('aBldMeta', metaAttr);
    const mesh = new InstancedMesh(geo, this.material, cap);
    mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    mesh.count = 0;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.visible = false;
    return { mesh, geo, cap, metaAttr };
  }

  private ensurePoolCap(shape: Shape, needed: number): BuildingPool {
    const cur = this.pools[shape];
    if (needed <= cur.cap) return cur;
    this.group.remove(cur.mesh);
    cur.geo.dispose();
    cur.mesh.dispose();
    const next = this.createPool(shape, Math.max(cur.cap * 2, needed));
    this.pools[shape] = next;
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
      const p = tile.c[i]! * 3;
      colors[k * 3] = this.colours[p]!;
      colors[k * 3 + 1] = this.colours[p + 1]!;
      colors[k * 3 + 2] = this.colours[p + 2]!;
    }
    return { count: n, matrices, colors, meta };
  }

  private drop(batch: Batch): void {
    batch.data = null;
    batch.visible = false;
  }

  private rebuildPools(ox: number, oy: number): void {
    const counts: [number, number] = [0, 0];
    for (const entry of this.binned.values()) {
      for (const b of entry.batches) {
        if (b.visible && b.data) counts[b.shape] += b.data.count;
      }
    }
    for (const shape of [0, 1] as const) {
      const total = counts[shape];
      const pool = this.ensurePoolCap(shape, total);
      const dstMat = pool.mesh.instanceMatrix.array as Float32Array;
      const dstCol = pool.mesh.instanceColor!.array as Float32Array;
      const dstMeta = pool.metaAttr.array as Float32Array;
      let off = 0;
      if (total > 0) {
        for (const entry of this.binned.values()) {
          for (const b of entry.batches) {
            if (!b.visible || !b.data || b.shape !== shape) continue;
            const d = b.data;
            dstMat.set(d.matrices, off * 16);
            for (let i = 0; i < d.count; i++) {
              const base = (off + i) * 16;
              dstMat[base + 12]! -= ox;
              dstMat[base + 14]! += oy;
            }
            dstCol.set(d.colors, off * 3);
            dstMeta.set(d.meta, off * 4);
            off += d.count;
          }
        }
        pool.mesh.instanceMatrix.needsUpdate = true;
        pool.mesh.instanceColor!.needsUpdate = true;
        pool.metaAttr.needsUpdate = true;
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
   * Call every frame with the camera position (three axes). At most `maxNew` batches are created per call, so flying into a new area
   * spreads its cost over several frames (buildings appear nearest-first as they are built).
   */
  update(camera: { x: number; z: number }, maxNew = 2): void {
    const cx = camera.x;
    const cy = -camera.z;
    // Light up Icelandic building windows softly as dawn/dusk/night falls!
    this.nightUniform.value = Math.max(0, Math.min(1, (0.78 - SKY_LIGHT.day) / 0.60));
    const g = this.data.grid;
    const reach = BUILDING_RANGE_M[0]! * this.reach;

    let dirty = false;
    if (!Number.isFinite(this.poolOriginX) || Math.abs(cx - this.poolOriginX) > 10000 || Math.abs(cy - this.poolOriginY) > 10000) {
      this.poolOriginX = Math.round(cx / 10000) * 10000;
      this.poolOriginY = Math.round(cy / 10000) * 10000;
      dirty = true;
    }

    // Bin tiles that come into range, and forget tiles that are well out of it.
    let binnedThisFrame = 0;
    for (const [key, tile] of this.tilesByKey) {
      const d = g.distanceToTile(tile.tx, tile.ty, cx, cy);
      const entry = this.binned.get(key);
      if (d < reach) {
        if (!entry && binnedThisFrame < 1) {
          this.bin(key, tile);
          binnedThisFrame++;
        }
      } else if (entry && d > reach * 1.6) {
        for (const b of entry.batches) {
          if (b.visible) dirty = true;
          this.drop(b);
        }
        this.binned.delete(key);
      }
    }

    const wanted: Array<{ batch: Batch; d: number }> = [];
    let batches = 0;
    let instances = 0;
    let triangles = 0;
    for (const entry of this.binned.values()) {
      for (const b of entry.batches) {
        const dx = Math.max(Math.abs(cx - b.cx) - b.half, 0);
        const dy = Math.max(Math.abs(cy - b.cy) - b.half, 0);
        const d = Math.hypot(dx, dy);
        const show = buildingBatchVisible(b.cls, d, b.visible, this.reach);
        if (!show) {
          if (b.visible) {
            b.visible = false;
            dirty = true;
          }
          if (b.data && buildingBatchShouldRelease(b.cls, d, this.reach)) this.drop(b);
          continue;
        }
        if (!b.data) {
          wanted.push({ batch: b, d });
          continue;
        }
        if (!b.visible) {
          b.visible = true;
          dirty = true;
        }
        batches++;
        instances += b.ids.length;
        triangles += b.ids.length * this.triangles[b.shape];
      }
    }
    wanted.sort((a, b) => a.d - b.d);
    for (let k = 0; k < wanted.length && k < maxNew; k++) {
      const b = wanted[k]!.batch;
      b.data = this.fillData(b);
      b.visible = true;
      dirty = true;
      batches++;
      instances += b.ids.length;
      triangles += b.ids.length * this.triangles[b.shape];
    }
    if (dirty) this.rebuildPools(this.poolOriginX, this.poolOriginY);
    this.visibleStats = { batches, instances, triangles };
  }

  /** Builds everything in range of a point at once. Used before the first frame so the start is not an empty landscape. */
  prime(x: number, y: number): void {
    const camera = { x, z: -y };
    for (let pass = 0; pass < 20; pass++) {
      this.update(camera, 1000);
      if (this.binned.size >= this.countInRange(x, y)) break;
    }
    this.update(camera, 1000);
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

