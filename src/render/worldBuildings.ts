import {
  BufferAttribute, BufferGeometry, Color, Group, InstancedBufferAttribute, InstancedMesh, MeshStandardMaterial, Vector4,
} from 'three';
import type { World } from '../sim';
import type { BuildingTile } from '../world/buildingData';
import {
  BUILDING_CELL_M, BUILDING_RANGE_M, buildingBatchShouldRelease, buildingBatchVisible, buildingClassOf, buildingIsPitched,
} from '../world/lod';
import type { LoadedWorld } from '../world/loadWorld';
import { SKY_LIGHT } from './sky';
import type { WeatherUniforms } from './weatherUniforms';

// Every building in Iceland, as boxes and little gabled houses. They are drawn in instanced batches, one batch per
// (tile, size class, square cell, shape). Big buildings are visible from far away and are few; small ones are numerous and are only
// drawn close up, so a batch of houses is created when you come within range and handed back when you leave (see lod.ts for the ranges).

type Shape = 0 | 1; // 0 = box with a flat roof, 1 = house with a gabled roof

interface Batch {
  tile: BuildingTile;
  cls: number;
  shape: Shape;
  /** Centre of the cell, world axes (x east, y north). */
  cx: number;
  cy: number;
  half: number;
  ids: Uint32Array;
  mesh: InstancedMesh | null;
  visible: boolean;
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
  private material: MeshStandardMaterial;
  private nightUniform = { value: 0 };
  private tilesByKey = new Map<number, BuildingTile>();
  private binned = new Map<number, Binned>();
  private colours: Float32Array;
  private triangles: [number, number];
  private visibleStats = { batches: 0, instances: 0, triangles: 0 };
  private readonly zones: readonly AirfieldZone[];

  /**
   * `airfield` (one zone or a list) marks the areas where the sim levels the ground around the runways: buildings there take their height from the sim,
   * so they sit on the flattened ground and not on the raw terrain.
   */
  constructor(private data: LoadedWorld, private sim: World, airfield?: AirfieldZone | readonly AirfieldZone[], private reach = 1, weatherUniforms?: WeatherUniforms) {
    this.zones = airfield === undefined ? [] : Array.isArray(airfield) ? (airfield as readonly AirfieldZone[]) : [airfield as AirfieldZone];
    const wxLight = weatherUniforms?.uWxLight ?? { value: new Vector4(0.6, 1, 0.3, 0) };
    const nightU = this.nightUniform;
    this.material = new MeshStandardMaterial({ vertexColors: true, roughness: 0.72, metalness: 0.12, envMapIntensity: 0.9 });
    this.material.onBeforeCompile = (shader) => {
      shader.uniforms.uBldNight = nightU;
      shader.uniforms.uWxLight = wxLight;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vBldLocalM;\nvarying vec3 vBldNorm;\nvarying float vBldY01;\nvarying float vBldSeed;')
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          vec3 bScale = vec3(1.0);
          float bSeed = 0.37;
          #ifdef USE_INSTANCING
            bScale = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
            bSeed = fract(sin(dot(instanceMatrix[3].xz, vec2(12.9898, 78.233))) * 43758.5453);
          #endif
          vBldLocalM = position * bScale;
          vBldNorm = normal;
          vBldY01 = position.y;
          vBldSeed = bSeed;`,
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          uniform float uBldNight;
          uniform vec4 uWxLight;
          varying vec3 vBldLocalM;
          varying vec3 vBldNorm;
          varying float vBldY01;
          varying float vBldSeed;
          float bldHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }`,
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          float isRoof = smoothstep(0.35, 0.55, vBldNorm.y);
          // Ground-contact AO anchors walls cleanly onto Icelandic terrain
          float wallAo = mix(0.68, 1.0, smoothstep(0.0, 0.28, vBldY01));
          // Procedural architectural window grid on walls (3.2 m horizontal, 3.0 m vertical stories)
          float wallU = abs(vBldNorm.x) > 0.5 ? vBldLocalM.z : vBldLocalM.x;
          float wallV = vBldLocalM.y;
          vec2 winCell = vec2(floor(wallU / 3.2), floor((wallV - 0.85) / 3.0));
          vec2 winF = fract(vec2(wallU / 3.2, (wallV - 0.85) / 3.0));
          float inWin = step(0.22, winF.x) * step(winF.x, 0.78) * step(0.26, winF.y) * step(winF.y, 0.78)
                      * step(0.9, wallV) * step(vBldY01, 0.88) * (1.0 - isRoof);
          float winLit = inWin * step(0.52, bldHash(winCell + vec2(vBldSeed * 53.0, vBldSeed * 19.0))) * uBldNight;
          // Icelandic painted corrugated-iron roof ribbing
          float rib = sin((vBldLocalM.x + vBldLocalM.z) * 10.5) * 0.045 * isRoof;
          diffuseColor.rgb = mix(diffuseColor.rgb * wallAo, diffuseColor.rgb * (1.0 + rib), isRoof);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.08, 0.13, 0.19), inWin * 0.88);
          diffuseColor.rgb *= mix(1.0, 0.80, clamp(uWxLight.w, 0.0, 1.0) * (0.25 + 0.55 * isRoof));`,
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
          roughnessFactor = mix(roughnessFactor, 0.42, isRoof);
          roughnessFactor = mix(roughnessFactor, 0.11, inWin);
          roughnessFactor = mix(roughnessFactor, 0.20, clamp(uWxLight.w, 0.0, 1.0) * isRoof * 0.65);`,
        )
        .replace(
          '#include <metalnessmap_fragment>',
          `#include <metalnessmap_fragment>
          metalnessFactor = mix(metalnessFactor, 0.36, isRoof);
          metalnessFactor = mix(metalnessFactor, 0.75, inWin);`,
        )
        .replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>
          totalEmissiveRadiance += vec3(1.15, 0.82, 0.42) * winLit * 1.35;`,
        );
    };
    this.material.customProgramCacheKey = () => 'sf2-world-buildings-pbr';
    for (const t of data.buildings) this.tilesByKey.set(data.grid.key(t.tx, t.ty), t);
    const palette = data.grid.index.palette;
    this.colours = new Float32Array(palette.length * 3);
    palette.forEach((hex, i) => {
      const c = new Color(hex);
      this.colours.set([c.r, c.g, c.b], i * 3);
    });
    this.triangles = [this.geometries[0].getAttribute('position').count / 3, this.geometries[1].getAttribute('position').count / 3];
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
        mesh: null,
        visible: false,
      });
    }
    const entry = { tile, batches };
    this.binned.set(key, entry);
    return entry;
  }

  private fill(batch: Batch): InstancedMesh {
    const { tile, ids } = batch;
    const g = this.data.grid;
    const west = g.west(tile.tx);
    const north = g.north(tile.ty);
    const hOffset = g.index.hOffset;
    const hStep = g.index.hStep;
    const mesh = new InstancedMesh(this.geometries[batch.shape], this.material, ids.length);
    const m = mesh.instanceMatrix.array as Float32Array;
    const colour = new Float32Array(ids.length * 3);
    const zones = this.zones;
    for (let k = 0; k < ids.length; k++) {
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
      m[o] = c * len; m[o + 1] = 0; m[o + 2] = -s * len; m[o + 3] = 0;
      m[o + 4] = 0; m[o + 5] = hh; m[o + 6] = 0; m[o + 7] = 0;
      m[o + 8] = s * wid; m[o + 9] = 0; m[o + 10] = c * wid; m[o + 11] = 0;
      m[o + 12] = x - batch.cx; m[o + 13] = ground - 1; m[o + 14] = -(y - batch.cy); m[o + 15] = 1;
      const p = tile.c[i]! * 3;
      colour[k * 3] = this.colours[p]!;
      colour[k * 3 + 1] = this.colours[p + 1]!;
      colour[k * 3 + 2] = this.colours[p + 2]!;
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.instanceColor = new InstancedBufferAttribute(colour, 3);
    mesh.position.set(batch.cx, 0, -batch.cy);
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    mesh.computeBoundingSphere();
    mesh.visible = false;
    this.group.add(mesh);
    return mesh;
  }

  private drop(batch: Batch): void {
    if (!batch.mesh) return;
    this.group.remove(batch.mesh);
    batch.mesh.dispose();
    batch.mesh = null;
    batch.visible = false;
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
        for (const b of entry.batches) this.drop(b);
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
          if (b.mesh) {
            b.mesh.visible = false;
            b.visible = false;
            if (buildingBatchShouldRelease(b.cls, d, this.reach)) this.drop(b);
          }
          continue;
        }
        if (!b.mesh) {
          wanted.push({ batch: b, d });
          continue;
        }
        b.mesh.visible = true;
        b.visible = true;
        batches++;
        instances += b.ids.length;
        triangles += b.ids.length * this.triangles[b.shape];
      }
    }
    wanted.sort((a, b) => a.d - b.d);
    for (let k = 0; k < wanted.length && k < maxNew; k++) {
      const b = wanted[k]!.batch;
      b.mesh = this.fill(b);
      b.mesh.visible = true;
      b.visible = true;
      batches++;
      instances += b.ids.length;
      triangles += b.ids.length * this.triangles[b.shape];
    }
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

