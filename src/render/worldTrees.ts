import { Color, Group, InstancedBufferAttribute, InstancedMesh, Vector4 } from 'three';
import type { MeshLambertMaterial } from 'three';
import type { World } from '../sim';
import { LC_CELLS, LC_CELL_M, type LandCoverField } from '../world/landcover';
import type { LoadedWorld } from '../world/loadWorld';
import { meshHeightAt } from '../world/tileMesh';
import { SPECIES, TREE_STRIDE, plantTrees, type Species, type TreePlan } from '../world/trees';
import { SCENERY_PROFILES, treeFarLevelWanted, type SceneryProfile } from '../world/scenery';
import { FOLIAGE_TINT, treeGeometry } from './treeModels';
import { newTreeRange, newTreeSway, swayStrength, treeMaterial } from './treeMaterial';
import { setTreeShadowSun, shadowQuad, treeShadowMaterial, treeShadowSun } from './treeShadow';
import { travelDirection } from './oceanSpectrum';

// Trees where Iceland has forests: birch and willow woods, and the planted spruce, pine and larch. Placement comes from the ground-cover
// map (src/world/trees.ts). They are drawn in instanced batches of 1.6 km squares, like the buildings, at two densities: dense and
// detailed close to the aircraft, sparse with bigger crowns farther out. Beyond the far range the forest is only colour on the ground
// (the satellite photo and the ground shader's forest class), which at that distance reads the same.

// How far the two levels reach, how many trees there are, and how detailed they are all come from the scenery tier (src/world/scenery.ts): by default,
// dense trees within 800 m of the aircraft and sparse, larger trees from there out to 3 km.
/** A batch is a 80 x 80 cell (1.6 km) square of a tile. */
export const TREE_BATCH_CELLS = 80;
const BATCH_M = TREE_BATCH_CELLS * LC_CELL_M;
const PER_SIDE = LC_CELLS / TREE_BATCH_CELLS;

interface Batch {
  tx: number;
  ty: number;
  /** Cell column and row of the batch's north-west corner in the tile's ground-cover map. */
  c0: number;
  r0: number;
  /** Centre of the batch, world axes (x east, y north). */
  cx: number;
  cy: number;
  meshes: [InstancedMesh[] | null, InstancedMesh[] | null];
  visible: [boolean, boolean];
  empty: [boolean, boolean];
}

export interface TreeStats {
  batches: number;
  drawn: number;
  trees: number;
  triangles: number;
}

export class WorldTrees {
  readonly group = new Group();
  /** The wind the near trees sway in (see treeMaterial.ts); set each frame by `setWind`. */
  private sway = newTreeSway();
  /** The distances the two levels fade at, shared by the tree and shadow shaders. */
  private range;
  /** Per level: the tree material (the near one sways and dissolves out, the far one dissolves in and out). */
  private materials: [MeshLambertMaterial, MeshLambertMaterial];
  /** Per level: the material for every tree's ground shadow (see treeShadow.ts); both read one sun, set each frame by `setSun`. */
  private sunUniform = { value: new Vector4(0, 1, 1, 0) };
  private shadowMaterials: [ReturnType<typeof treeShadowMaterial>, ReturnType<typeof treeShadowMaterial>];
  private batches = new Map<string, Batch>();
  /** Per species: the foliage colour at a tint of 0 and of 1 (linear). */
  private tint = new Map<Species, [Color, Color]>(
    ([SPECIES.spruce, SPECIES.pine, SPECIES.larch, SPECIES.birch] as const).map((sp) => [sp, [new Color(FOLIAGE_TINT[sp][0]), new Color(FOLIAGE_TINT[sp][1])]]),
  );
  private stat: TreeStats = { batches: 0, drawn: 0, trees: 0, triangles: 0 };

  /** `fields` is the terrain's table of decoded ground-cover maps (it fills and empties as the aircraft moves). `profile` is the scenery tier (default: medium). */
  constructor(private data: LoadedWorld, private sim: World, private fields: Map<number, LandCoverField>, readonly profile: SceneryProfile = SCENERY_PROFILES.medium) {
    this.range = newTreeRange(profile.treeNearM, profile.treeFarM);
    this.materials = [treeMaterial(0, this.sway, this.range, profile.treeSway), treeMaterial(1, this.sway, this.range)];
    this.shadowMaterials = [treeShadowMaterial(0, this.sunUniform, this.range), treeShadowMaterial(1, this.sunUniform, this.range)];
  }

  private fill(batch: Batch, level: 0 | 1, field: LandCoverField): InstancedMesh[] {
    const g = this.data.grid;
    const { tx, ty } = batch;
    const west = g.west(tx);
    const north = g.north(ty);
    const plan: TreePlan = plantTrees(field, tx, ty, batch.c0, batch.r0, TREE_BATCH_CELLS, level, this.profile.treeDensity);
    const smooth = (x: number, y: number) => this.sim.groundHeight(x, y);
    const out: InstancedMesh[] = [];
    /** One mesh for the trees of one species out of a plan's buffer (`index` lists the trees of that species). */
    const make = (species: Species, buf: Float32Array, index: number[]) => {
      const n = index.length;
      if (n === 0) return;
      const geometry = treeGeometry(species, level, this.profile.treeRich);
      const mesh = new InstancedMesh(geometry, this.materials[level], n);
      mesh.userData.tris = geometry.getAttribute('position').count / 3;
      const m = mesh.instanceMatrix.array as Float32Array;
      const colours = new Float32Array(n * 3);
      // The slope of the ground at each tree's foot, for its shadow: rise per metre towards east and towards south.
      const slope = new Float32Array(n * 2);
      const c = new Color();
      const [dark, light] = this.tint.get(species)!;
      for (let i = 0; i < n; i++) {
        const o = index[i]! * TREE_STRIDE;
        const x = west + buf[o]!;
        const y = north - buf[o + 1]!;
        const h = buf[o + 2]!;
        const w = buf[o + 3]!;
        const yaw = buf[o + 4]!;
        const cs = Math.cos(yaw);
        const sn = Math.sin(yaw);
        const ground = meshHeightAt(g, smooth, x, y);
        const SLOPE_STEP_M = 6;
        slope[i * 2] = (meshHeightAt(g, smooth, x + SLOPE_STEP_M, y) - meshHeightAt(g, smooth, x - SLOPE_STEP_M, y)) / (2 * SLOPE_STEP_M);
        slope[i * 2 + 1] = -(meshHeightAt(g, smooth, x, y + SLOPE_STEP_M) - meshHeightAt(g, smooth, x, y - SLOPE_STEP_M)) / (2 * SLOPE_STEP_M);
        const k = i * 16;
        m[k] = cs * w; m[k + 1] = 0; m[k + 2] = -sn * w; m[k + 3] = 0;
        m[k + 4] = 0; m[k + 5] = h; m[k + 6] = 0; m[k + 7] = 0;
        m[k + 8] = sn * w; m[k + 9] = 0; m[k + 10] = cs * w; m[k + 11] = 0;
        m[k + 12] = x - batch.cx; m[k + 13] = ground - 0.4; m[k + 14] = -(y - batch.cy); m[k + 15] = 1;
        c.copy(dark).lerp(light, buf[o + 5]!);
        colours[i * 3] = c.r; colours[i * 3 + 1] = c.g; colours[i * 3 + 2] = c.b;
      }
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor = new InstancedBufferAttribute(colours, 3);
      mesh.position.set(batch.cx, 0, -batch.cy);
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      mesh.computeBoundingSphere();
      mesh.visible = false;
      this.group.add(mesh);
      out.push(mesh);
      if (!this.profile.treeShadows) return;
      // Its shadow on the ground: a quad per tree that reads the tree's own matrix (shared with the tree mesh) and the slope above.
      const quad = shadowQuad();
      quad.setAttribute('aSlope', new InstancedBufferAttribute(slope, 2));
      const shade = new InstancedMesh(quad, this.shadowMaterials[level], n);
      shade.instanceMatrix = mesh.instanceMatrix;
      shade.userData.shadow = true;
      shade.userData.tris = 0;
      shade.position.copy(mesh.position);
      shade.matrixAutoUpdate = false;
      shade.updateMatrix();
      shade.frustumCulled = false;
      shade.visible = false;
      shade.renderOrder = 3;
      this.group.add(shade);
      out.push(shade);
    };
    // Sort each plan's trees into the species' own meshes.
    const bySpecies = new Map<Species, number[]>();
    const sort = (buf: Float32Array, count: number) => {
      for (let i = 0; i < count; i++) {
        const sp = buf[i * TREE_STRIDE + 6]! as Species;
        let list = bySpecies.get(sp);
        if (!list) bySpecies.set(sp, (list = []));
        list.push(i);
      }
      for (const [sp, list] of bySpecies) make(sp, buf, list);
      bySpecies.clear();
    };
    sort(plan.conifer, plan.nConifer);
    sort(plan.broad, plan.nBroad);
    return out;
  }

  private drop(batch: Batch, level: 0 | 1): void {
    const list = batch.meshes[level];
    if (!list) return;
    for (const m of list) {
      this.group.remove(m);
      m.dispose();
      if (m.userData.shadow) m.geometry.dispose();
    }
    batch.meshes[level] = null;
    batch.visible[level] = false;
    batch.empty[level] = false;
  }

  /** Call every frame with the camera position (three axes). At most `maxNew` batch levels are built per call. */
  update(camera: { x: number; z: number }, maxNew = 2): void {
    const cx = camera.x;
    const cy = -camera.z;
    const g = this.data.grid;
    const nearM = this.profile.treeNearM;
    const farM = this.profile.treeFarM;
    const reach = farM + BATCH_M;
    const wanted: Array<{ batch: Batch; level: 0 | 1; d: number; field: LandCoverField }> = [];
    let drawn = 0;
    let trees = 0;
    let triangles = 0;

    for (const [key, field] of this.fields) {
      const tx = key % g.nx;
      const ty = Math.floor(key / g.nx);
      if (g.distanceToTile(tx, ty, cx, cy) > reach) continue;
      const west = g.west(tx);
      const north = g.north(ty);
      for (let j = 0; j < PER_SIDE; j++) {
        for (let i = 0; i < PER_SIDE; i++) {
          const bx = west + (i + 0.5) * BATCH_M;
          const by = north - (j + 0.5) * BATCH_M;
          const d = Math.hypot(Math.max(Math.abs(cx - bx) - BATCH_M / 2, 0), Math.max(Math.abs(cy - by) - BATCH_M / 2, 0));
          if (d > farM * 1.1) continue;
          const dFar = Math.hypot(Math.abs(cx - bx) + BATCH_M / 2, Math.abs(cy - by) + BATCH_M / 2);
          const id = `${key}:${i}:${j}`;
          let batch = this.batches.get(id);
          if (!batch) {
            batch = { tx, ty, c0: i * TREE_BATCH_CELLS, r0: j * TREE_BATCH_CELLS, cx: bx, cy: by, meshes: [null, null], visible: [false, false], empty: [false, false] };
            this.batches.set(id, batch);
          }
          for (const level of [0, 1] as const) {
            // No dense level at all on the low tier: the sparse trees start at the aircraft.
            if (level === 0 && nearM <= 0) continue;
            // Dense level only close. The sparse level is built for every batch that has any tree beyond a little inside the near range (judged by
            // the batch's far corner, not its near edge: the shader fades each tree by its own distance, so a batch that straddles the near range
            // needs both levels or the trees past the dense fade are simply missing).
            const show = level === 0 ? d < nearM * (batch.visible[0] ? 1.1 : 1) : treeFarLevelWanted(d, dFar, nearM, farM, batch.visible[1]);
            const list = batch.meshes[level];
            if (!show) {
              if (list) for (const m of list) m.visible = false;
              batch.visible[level] = false;
              continue;
            }
            if (batch.empty[level]) continue;
            if (!list) {
              wanted.push({ batch, level, d, field });
              continue;
            }
            for (const m of list) m.visible = true;
            batch.visible[level] = true;
            drawn += list.filter((m) => !m.userData.shadow).length;
            for (const m of list) {
              if (m.userData.shadow) continue;
              trees += m.count;
              triangles += m.count * (m.userData.tris as number);
            }
          }
        }
      }
    }
    wanted.sort((a, b) => a.d - b.d);
    for (let k = 0; k < wanted.length && k < maxNew; k++) {
      const { batch, level, field } = wanted[k]!;
      const list = this.fill(batch, level, field);
      batch.meshes[level] = list;
      batch.empty[level] = list.length === 0;
      batch.visible[level] = list.length > 0;
      for (const m of list) {
        m.visible = true;
        if (m.userData.shadow) continue;
        drawn++;
        trees += m.count;
        triangles += m.count * (m.userData.tris as number);
      }
    }

    // Give back batches that are well out of range (their ground-cover map may also have been dropped).
    for (const [id, batch] of this.batches) {
      const d = Math.hypot(cx - batch.cx, cy - batch.cy);
      if (d > farM * 1.8 + BATCH_M || !this.fields.has(batch.ty * g.nx + batch.tx)) {
        this.drop(batch, 0);
        this.drop(batch, 1);
        this.batches.delete(id);
      }
    }
    this.stat = { batches: this.batches.size, drawn, trees, triangles };
  }

  /** Tell the shadows where the sun is: `sun` is the unit vector towards it (three axes) and `sunVisible` the share of its light that gets through the cloud (0..1). */
  setSun(sun: { x: number; y: number; z: number }, sunVisible: number): void {
    setTreeShadowSun(this.shadowMaterials[0], treeShadowSun(sun, sunVisible));
  }

  /** Tell the trees about the wind: the compass bearing it blows FROM, its speed in m/s, and the weather clock in seconds (the sway runs on it). */
  setWind(fromDeg: number, windMs: number, clockS: number): void {
    const [dx, dz] = travelDirection(fromDeg);
    this.sway.value.set(dx, dz, swayStrength(windMs), clockS);
  }

  /** Plants everything in range of a point at once. Used before the first frame so the start is not a bare landscape. */
  prime(x: number, y: number): void {
    const camera = { x, z: -y };
    for (let pass = 0; pass < 8; pass++) this.update(camera, 1000);
  }

  stats(): TreeStats {
    return this.stat;
  }

  /** For the check tools: how many shadow meshes exist and show, and what the shared shadow uniform holds now. */
  shadowInfo(): { meshes: number; shown: number; instances: number; uTS: number[] } {
    let meshes = 0;
    let shown = 0;
    let instances = 0;
    for (const o of this.group.children) {
      if (!o.userData.shadow) continue;
      meshes++;
      if (o.visible) {
        shown++;
        instances += (o as InstancedMesh).count;
      }
    }
    const u = this.sunUniform.value;
    return { meshes, shown, instances, uTS: [u.x, u.y, u.z, u.w].map((v) => +v.toFixed(3)) };
  }
}
