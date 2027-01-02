import { BufferGeometry, Color, Group, InstancedBufferAttribute, InstancedMesh, Vector4 } from 'three';
import type { MeshStandardNodeMaterial } from 'three/webgpu';
import type { World } from '../sim';
import { isBatchInViewSector, quantizeHeadingSector } from '../world/frustumCull';
import { LC_CELLS, LC_CELL_M, type LandCoverField } from '../world/landcover';
import type { LoadedWorld } from '../world/loadWorld';
import { meshHeightAt } from '../world/tileMesh';
import { felledMatrix, treeFall, treeFallReach, type TreeBlast } from '../world/treeFall';
import { CROWN_SCALE, SPECIES, TREE_STRIDE, plantTrees, type Species, type TreePlan } from '../world/trees';
import { SCENERY_PROFILES, treeFarLevelWanted, type SceneryProfile } from '../world/scenery';
import { treeGeometry, treeThemeById, type TreeBiomeTheme } from './treeModels';
import { newTreeHandover, newTreeRange, newTreeSway, swayStrength, treeMaterial, type TreeHandover, type TreeRung } from './treeMaterial';
import { bakedTree, triangles as trianglesOf } from './bakedTrees';
import { CloseTrees, type Stand } from './closeTrees';
import { getEnvTexture } from './textureLoader';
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

interface SpeciesBatchData {
  species: Species;
  count: number;
  /** Local matrices whose `[12..14]` hold world `(x, ground - 0.4, -y)`. */
  matrices: Float32Array;
  colors: Float32Array;
  /** `(worldX, -worldY, heightScale)` per tree for exact instanced curvature and wind gusts. */
  inst: Float32Array;
}

interface TreeBatchLevelData {
  bySpecies: SpeciesBatchData[];
  totalCount: number;
  /** `pose` holds world `(x, ground - 0.4, -y, h)` and `slope` holds `(sx, sy, w)`. */
  shadowPose: Float32Array;
  shadowSlope: Float32Array;
  /** The trees that lie on the ground, so that they can be laid again when the ground under them is drawn at another height. */
  lying: LyingTree[];
}

interface LyingTree { matrices: Float32Array; k: number; x: number; y: number; h: number; w: number; dir: number; foot: number; tip: number }

interface TreePool {
  level: 0 | 1;
  species: Species;
  mesh: InstancedMesh;
  geo: BufferGeometry;
  instAttr: InstancedBufferAttribute;
  tris: number;
  cap: number;
}

interface TreeShadowPool {
  level: 0 | 1;
  mesh: InstancedMesh;
  geo: BufferGeometry;
  poseAttr: InstancedBufferAttribute;
  slopeAttr: InstancedBufferAttribute;
  cap: number;
}

interface Batch {
  tx: number;
  ty: number;
  /** Cell column and row of the batch's north-west corner in the tile's ground-cover map. */
  c0: number;
  r0: number;
  /** Centre of the batch, world axes (x east, y north). */
  cx: number;
  cy: number;
  data: [TreeBatchLevelData | null, TreeBatchLevelData | null];
  visible: [boolean, boolean];
  empty: [boolean, boolean];
}

export interface TreeStats {
  batches: number;
  drawn: number;
  trees: number;
  triangles: number;
}

/** A crater as the strike system keeps it. */
interface Crater { pos: { x: number; y: number }; r: number; paved?: boolean }

export class WorldTrees {
  readonly group = new Group();
  /** The wind the near trees sway in (see treeMaterial.ts); set each frame by `setWind`. */
  private sway = newTreeSway();
  /** The distances the two levels fade at, shared by the tree and shadow shaders. */
  private range;
  /** Per level: the tree material (the near one sways and dissolves out, the far one dissolves in and out). */
  private materials: [MeshStandardNodeMaterial, MeshStandardNodeMaterial];
  /** Per level: the material for every tree's ground shadow (see treeShadow.ts); both read one sun, set each frame by `setSun`. */
  private sunUniform = { value: new Vector4(0, 1, 1, 0) };
  private shadowMaterials: [ReturnType<typeof treeShadowMaterial>, ReturnType<typeof treeShadowMaterial>];
  /** The full trees round the aircraft (closeTrees.ts), and the distances they hand over to this class's near level at. */
  private close: CloseTrees | null = null;
  private handover: TreeHandover | null = null;
  private batches = new Map<string, Batch>();
  private treePools = new Map<string, TreePool>();
  private shadowPools: [TreeShadowPool | null, TreeShadowPool | null] = [null, null];
  private poolOriginX = Number.NaN;
  private poolOriginY = Number.NaN;
  /** Active theater tree theme (swaps models & tints across the 4 fixed species slots with zero extra draw calls). */
  readonly theme: TreeBiomeTheme;
  /** Per species: the foliage colour at a tint of 0 and of 1 (linear). */
  private tint: Map<Species, [Color, Color]>;
  private drawn: { shownHeight(x: number, y: number): number | null } | null = null;
  /** Bombs of earlier flights, and of this one: `flown` is the strike system's own list, of which everything up to `lastFlown` is in `blasts`. */
  private oldBlasts: TreeBlast[] = [];
  private blasts: TreeBlast[] = [];
  private frame = 0;
  /** Batches whose trees fell since the last update. */
  private felled: Array<[0 | 1, TreeBatchLevelData]> = [];
  private flown: ReadonlyArray<Crater> | null = null;
  private lastFlown: Crater | null = null;
  private stat: TreeStats = { batches: 0, drawn: 0, trees: 0, triangles: 0 };

  /** `fields` is the terrain's table of decoded ground-cover maps (it fills and empties as the aircraft moves). `profile` is the scenery tier (default: medium). */
  constructor(
    private data: LoadedWorld,
    private sim: World,
    private fields: Map<number, LandCoverField>,
    readonly profile: SceneryProfile = SCENERY_PROFILES.medium,
    themeId = 'subarctic',
  ) {
    this.theme = treeThemeById(themeId);
    this.tint = new Map<Species, [Color, Color]>(
      ([SPECIES.spruce, SPECIES.pine, SPECIES.larch, SPECIES.birch] as const).map((sp) => [
        sp,
        [new Color(this.theme.tints[sp][0]), new Color(this.theme.tints[sp][1])],
      ]),
    );
    this.range = newTreeRange(profile.treeNearM, profile.treeFarM);
    // The models grown with EZ-Tree, if this theme has them and they came: full trees round the aircraft, lighter ones behind those.
    const grown = this.theme.baked && profile.treeMidM > 0 && getEnvTexture('tree-atlas') && bakedTree('spruce', 'near') ? this.theme.baked : null;
    this.handover = grown ? newTreeHandover(profile.treeCloseM, profile.treeMidM, (this.theme.bare?.length ?? 0) > 0) : null;
    this.materials = [treeMaterial(0, this.sway, this.range, profile.treeSway), treeMaterial(1, this.sway, this.range)];
    if (grown) {
      const rung = (r: TreeRung) => {
        const make = (depthOnly: boolean) => treeMaterial(0, this.sway, this.range, profile.treeSway, this.handover, r, depthOnly);
        return { lit: make(false), depth: make(true) };
      };
      this.close = new CloseTrees(this.group, { close: rung('close'), mid: rung('mid'), near: rung('near') }, grown, profile.treeCloseM, profile.treeMidM, profile.treeNearM + 30);
    }
    this.shadowMaterials = [treeShadowMaterial(0, this.sunUniform, this.range), treeShadowMaterial(1, this.sunUniform, this.range)];
  }

  private ensureTreePool(level: 0 | 1, species: Species, needed: number): TreePool {
    const key = `${level}:${species}`;
    const cur = this.treePools.get(key);
    if (cur && needed <= cur.cap) return cur;
    if (cur) {
      this.group.remove(cur.mesh);
      cur.geo.dispose();
      cur.mesh.dispose();
    }
    const cap = Math.max(cur ? cur.cap * 2 : 8192, needed);
    const srcGeo = treeGeometry(species, level, this.profile.treeRich, this.theme.id);
    const geometry = new BufferGeometry();
    for (const [attrName, attr] of Object.entries(srcGeo.attributes)) geometry.setAttribute(attrName, attr);
    if (srcGeo.index) geometry.setIndex(srcGeo.index);
    if (srcGeo.boundingSphere) geometry.boundingSphere = srcGeo.boundingSphere.clone();
    const instAttr = new InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    geometry.setAttribute('aTreeInst', instAttr);
    const mesh = new InstancedMesh(geometry, this.materials[level], cap);
    mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    mesh.count = 0;
    mesh.frustumCulled = false;
    mesh.visible = false;
    this.group.add(mesh);
    const pool: TreePool = { level, species, mesh, geo: geometry, instAttr, tris: trianglesOf(geometry), cap };
    this.treePools.set(key, pool);
    return pool;
  }

  private ensureShadowPool(level: 0 | 1, needed: number): TreeShadowPool {
    const cur = this.shadowPools[level];
    if (cur && needed <= cur.cap) return cur;
    if (cur) {
      this.group.remove(cur.mesh);
      cur.geo.dispose();
      cur.mesh.dispose();
    }
    const cap = Math.max(cur ? cur.cap * 2 : 16384, needed);
    const geo = shadowQuad();
    const poseAttr = new InstancedBufferAttribute(new Float32Array(cap * 4), 4);
    const slopeAttr = new InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    geo.setAttribute('aTreePose', poseAttr);
    geo.setAttribute('aSlope', slopeAttr);
    const mesh = new InstancedMesh(geo, this.shadowMaterials[level], cap);
    mesh.userData.shadow = true;
    mesh.userData.tris = 0;
    mesh.count = 0;
    mesh.frustumCulled = false;
    mesh.visible = false;
    mesh.renderOrder = 3;
    this.group.add(mesh);
    const pool: TreeShadowPool = { level, mesh, geo, poseAttr, slopeAttr, cap };
    this.shadowPools[level] = pool;
    return pool;
  }

  private fillData(batch: Batch, level: 0 | 1, field: LandCoverField): TreeBatchLevelData {
    const g = this.data.grid;
    const { tx, ty } = batch;
    const west = g.west(tx);
    const north = g.north(ty);
    const plan: TreePlan = plantTrees(field, tx, ty, batch.c0, batch.r0, TREE_BATCH_CELLS, level, this.profile.treeDensity, this.theme.shape);
    const smooth = (x: number, y: number) => this.sim.groundHeight(x, y);
    const bySpeciesOut: SpeciesBatchData[] = [];
    const poseParts: Float32Array[] = [];
    const slopeParts: Float32Array[] = [];
    let totalCount = 0;

    const buildSpecies = (species: Species, buf: Float32Array, index: number[]) => {
      const n = index.length;
      if (n === 0) return;
      const matrices = new Float32Array(n * 16);
      const colors = new Float32Array(n * 3);
      const inst = new Float32Array(n * 3);
      const pose = new Float32Array(n * 4);
      const slope = new Float32Array(n * 3);
      const c = new Color();
      const [dark, light] = this.tint.get(species)!;
      const SLOPE_STEP_M = 6;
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
        slope[i * 3] = (meshHeightAt(g, smooth, x + SLOPE_STEP_M, y) - meshHeightAt(g, smooth, x - SLOPE_STEP_M, y)) / (2 * SLOPE_STEP_M);
        slope[i * 3 + 1] = -(meshHeightAt(g, smooth, x, y + SLOPE_STEP_M) - meshHeightAt(g, smooth, x, y - SLOPE_STEP_M)) / (2 * SLOPE_STEP_M);
        slope[i * 3 + 2] = this.theme.bare?.includes(species) ? -w : w;
        pose[i * 4] = x;
        pose[i * 4 + 1] = ground - 0.4;
        pose[i * 4 + 2] = -y;
        pose[i * 4 + 3] = h;
        const k = i * 16;
        matrices[k] = cs * w; matrices[k + 1] = 0; matrices[k + 2] = -sn * w; matrices[k + 3] = 0;
        matrices[k + 4] = 0; matrices[k + 5] = h; matrices[k + 6] = 0; matrices[k + 7] = 0;
        matrices[k + 8] = sn * w; matrices[k + 9] = 0; matrices[k + 10] = cs * w; matrices[k + 11] = 0;
        matrices[k + 12] = x; matrices[k + 13] = ground - 0.4; matrices[k + 14] = -y; matrices[k + 15] = 1;
        c.copy(dark).lerp(light, buf[o + 5]!);
        colors[i * 3] = c.r; colors[i * 3 + 1] = c.g; colors[i * 3 + 2] = c.b;
        inst[i * 3] = x; inst[i * 3 + 1] = -y; inst[i * 3 + 2] = h;
      }
      bySpeciesOut.push({ species, count: n, matrices, colors, inst });
      if (this.profile.treeShadows) {
        poseParts.push(pose);
        slopeParts.push(slope);
      }
      totalCount += n;
    };

    const bySpecies = new Map<Species, number[]>();
    const sort = (buf: Float32Array, count: number) => {
      for (let i = 0; i < count; i++) {
        const sp = buf[i * TREE_STRIDE + 6]! as Species;
        let list = bySpecies.get(sp);
        if (!list) bySpecies.set(sp, (list = []));
        list.push(i);
      }
      for (const [sp, list] of bySpecies) buildSpecies(sp, buf, list);
      bySpecies.clear();
    };
    sort(plan.conifer, plan.nConifer);
    sort(plan.broad, plan.nBroad);

    const shadowPose = this.profile.treeShadows ? new Float32Array(totalCount * 4) : new Float32Array(0);
    const shadowSlope = this.profile.treeShadows ? new Float32Array(totalCount * 3) : new Float32Array(0);
    if (this.profile.treeShadows && totalCount > 0) {
      let off = 0;
      for (let p = 0; p < poseParts.length; p++) {
        const ps = poseParts[p]!;
        const sl = slopeParts[p]!;
        shadowPose.set(ps, off * 4);
        shadowSlope.set(sl, off * 3);
        off += ps.length / 4;
      }
    }
    const out = { bySpecies: bySpeciesOut, totalCount, shadowPose, shadowSlope, lying: [] };
    for (const list of [this.oldBlasts, this.blasts]) for (const b of list) if (this.reaches(b, batch)) this.knock(out, level, b);
    return out;
  }

  private reaches(b: TreeBlast, batch: Batch): boolean {
    const m = BATCH_M / 2 + treeFallReach(b);
    return Math.abs(b.x - batch.cx) < m && Math.abs(b.y - batch.cy) < m;
  }

  /** Fells the trees of one batch round a burst, in place. True if any fell. */
  private knock(d: TreeBatchLevelData, level: 0 | 1, b: TreeBlast): boolean {
    const reach = treeFallReach(b);
    let any = false;
    let off = 0;
    for (const sp of d.bySpecies) {
      const m = sp.matrices;
      for (let i = 0; i < sp.count; i++) {
        const x = sp.inst[i * 3]!;
        const y = -sp.inst[i * 3 + 1]!;
        if (Math.abs(x - b.x) > reach || Math.abs(y - b.y) > reach) continue;
        const fall = treeFall(b, x, y);
        if (fall === null) continue;
        const k = i * 16;
        const lying = m[k + 4] !== 0 || m[k + 6] !== 0;
        if (lying ? fall !== 'gone' : m[k + 5] === 0) continue;
        any = true;
        let shade = 0;
        if (fall === 'gone') {
          m.fill(0, k, k + 12);
          d.lying = d.lying.filter((t) => t.matrices !== m || t.k !== k);
        } else {
          const h = m[k + 5]!;
          const w = Math.hypot(m[k]!, m[k + 2]!) / CROWN_SCALE[level]!; // the far trees' extra breadth is for a standing wood
          const tree: LyingTree = { matrices: m, k, x, y, h, w, dir: fall, foot: Number.NaN, tip: 0 };
          this.lay(tree);
          d.lying.push(tree);
          shade = w * 0.4;
        }
        if (d.shadowPose.length > 0) d.shadowPose[(off + i) * 4 + 3] = shade;
      }
      off += sp.count;
    }
    return any;
  }

  /** Puts a felled tree on the ground as it is drawn now: lying flat, it shows every step between that and the plain map. False if it lies there already. */
  private lay(t: LyingTree): boolean {
    const g = this.data.grid;
    const smooth = (x: number, y: number) => this.sim.groundHeight(x, y);
    const at = (x: number, y: number) => this.drawn?.shownHeight(x, y) ?? meshHeightAt(g, smooth, x, y);
    const foot = at(t.x, t.y);
    const tip = at(t.x + Math.cos(t.dir) * t.h, t.y + Math.sin(t.dir) * t.h);
    if (Math.abs(foot - t.foot) < 0.05 && Math.abs(tip - t.tip) < 0.05) return false;
    t.foot = foot;
    t.tip = tip;
    felledMatrix(t.matrices, t.k, t.x, t.y, foot, t.h, t.w, t.dir, tip - foot);
    return true;
  }

  /** The terrain as it is drawn, for trees that lie on it. */
  setDrawnGround(drawn: { shownHeight(x: number, y: number): number | null }): void {
    this.drawn = drawn;
  }

  /** The craters earlier flights left (campaign/scars.ts). Call it before the trees are planted, or the woods round here are planted again. */
  setOldBlasts(blasts: TreeBlast[]): void {
    this.oldBlasts = blasts;
    this.replant();
  }

  private replant(): void {
    for (const batch of this.batches.values()) for (const level of [0, 1] as const) this.drop(batch, level);
    this.poolOriginX = Number.NaN; // every pool is filled again
  }

  /** Call every frame with the strike system's craters: trees fall where a new one appears. */
  setCraters(craters: ReadonlyArray<Crater>): void {
    if (craters !== this.flown) {
      this.flown = craters;
      this.lastFlown = null;
      if (this.blasts.length > 0) {
        this.blasts = [];
        this.replant();
      }
    }
    const newest = craters[craters.length - 1] ?? null;
    if (!newest || newest === this.lastFlown) return;
    for (let i = craters.indexOf(this.lastFlown!) + 1; i < craters.length; i++) {
      const c = craters[i]!;
      if (c.paved) continue;
      const b = { x: c.pos.x, y: c.pos.y, r: c.r };
      this.blasts.push(b);
      for (const batch of this.batches.values()) {
        if (!this.reaches(b, batch)) continue;
        for (const level of [0, 1] as const) {
          const d = batch.data[level];
          if (d && this.knock(d, level, b) && batch.visible[level]) this.felled.push([level, d]);
        }
      }
    }
    this.lastFlown = newest;
  }

  private drop(batch: Batch, level: 0 | 1): void {
    batch.data[level] = null;
    batch.visible[level] = false;
    batch.empty[level] = false;
  }

  private rebuildPools(ox: number, oy: number, dirtyTrees: Set<string> | null, dirtyShadowMask: number): void {
    const speciesTotals = new Map<string, { level: 0 | 1; species: Species; total: number }>();
    const shadowTotals: [number, number] = [0, 0];

    for (const batch of this.batches.values()) {
      for (const level of [0, 1] as const) {
        const d = batch.data[level];
        if (!batch.visible[level] || !d || d.totalCount === 0) continue;
        shadowTotals[level] += d.totalCount;
        if (level === 0 && this.close) continue; // closeTrees.ts draws these
        for (const sp of d.bySpecies) {
          const key = `${level}:${sp.species}`;
          if (dirtyTrees && !dirtyTrees.has(key)) continue;
          const prev = speciesTotals.get(key);
          if (prev) prev.total += sp.count;
          else speciesTotals.set(key, { level, species: sp.species, total: sp.count });
        }
      }
    }

    for (const [key, pool] of this.treePools) {
      if (dirtyTrees && !dirtyTrees.has(key)) continue;
      if (!speciesTotals.has(key)) {
        pool.mesh.count = 0;
        pool.mesh.visible = false;
      }
    }

    const activePools = new Map<string, { pool: TreePool; off: number }>();
    for (const [key, info] of speciesTotals) {
      const pool = this.ensureTreePool(info.level, info.species, info.total);
      activePools.set(key, { pool, off: 0 });
    }

    if (activePools.size > 0) {
      for (const batch of this.batches.values()) {
        for (const level of [0, 1] as const) {
          const d = batch.data[level];
          if (!batch.visible[level] || !d || d.totalCount === 0) continue;
          for (const sp of d.bySpecies) {
            const entry = activePools.get(`${level}:${sp.species}`);
            if (!entry) continue;
            const dstMat = entry.pool.mesh.instanceMatrix.array as Float32Array;
            const dstCol = entry.pool.mesh.instanceColor!.array as Float32Array;
            const dstInst = entry.pool.instAttr.array as Float32Array;
            dstMat.set(sp.matrices, entry.off * 16);
            for (let i = 0; i < sp.count; i++) {
              const base = (entry.off + i) * 16;
              dstMat[base + 12]! -= ox;
              dstMat[base + 14]! += oy;
            }
            dstCol.set(sp.colors, entry.off * 3);
            dstInst.set(sp.inst, entry.off * 3);
            entry.off += sp.count;
          }
        }
      }

      for (const { pool, off } of activePools.values()) {
        pool.mesh.position.set(ox, 0, -oy);
        pool.mesh.count = off;
        pool.mesh.visible = off > 0;
        if (off > 0) {
          pool.mesh.instanceMatrix.needsUpdate = true;
          pool.mesh.instanceColor!.needsUpdate = true;
          pool.instAttr.needsUpdate = true;
        }
      }
    }

    if (this.profile.treeShadows) {
      for (const level of [0, 1] as const) {
        if ((dirtyShadowMask & (1 << level)) === 0) continue;
        const total = shadowTotals[level];
        if (total === 0) {
          const cur = this.shadowPools[level];
          if (cur) {
            cur.mesh.count = 0;
            cur.mesh.visible = false;
          }
          continue;
        }
        const sp = this.ensureShadowPool(level, total);
        const dstPose = sp.poseAttr.array as Float32Array;
        const dstSlope = sp.slopeAttr.array as Float32Array;
        let off = 0;
        for (const batch of this.batches.values()) {
          const d = batch.data[level];
          if (!batch.visible[level] || !d || d.totalCount === 0) continue;
          dstPose.set(d.shadowPose, off * 4);
          for (let i = 0; i < d.totalCount; i++) {
            const base = (off + i) * 4;
            dstPose[base]! -= ox;
            dstPose[base + 2]! += oy;
          }
          dstSlope.set(d.shadowSlope, off * 3);
          off += d.totalCount;
        }
        sp.mesh.position.set(ox, 0, -oy);
        sp.mesh.count = total;
        sp.mesh.visible = true;
        sp.poseAttr.needsUpdate = true;
        sp.slopeAttr.needsUpdate = true;
      }
    }
  }

  /** Call every frame with the camera position (three axes). At most `maxNew` batch levels are built per call within `budgetMs` ms. */
  update(camera: { x: number; y?: number; z: number }, maxNew = 2, camFwd?: { x: number; z: number }, budgetMs = 2.0): void {
    const tStart = maxNew < 500 && typeof performance !== 'undefined' ? performance.now() : 0;
    const cx = camera.x;
    const cy = -camera.z;
    const g = this.data.grid;
    const nearM = this.profile.treeNearM;
    const farM = this.profile.treeFarM;
    const reach = farM + BATCH_M;
    const sector = camFwd ? quantizeHeadingSector(camFwd.x, -camFwd.z) : null;
    const wanted: Array<{ batch: Batch; level: 0 | 1; d: number; field: LandCoverField }> = [];
    let rebuildAll = false;
    const dirtyTrees = new Set<string>();
    let dirtyShadowMask = 0;
    if (!Number.isFinite(this.poolOriginX) || Math.abs(cx - this.poolOriginX) > 10000 || Math.abs(cy - this.poolOriginY) > 10000) {
      this.poolOriginX = Math.round(cx / 10000) * 10000;
      this.poolOriginY = Math.round(cy / 10000) * 10000;
      rebuildAll = true;
      dirtyShadowMask = 0b11;
    }

    const markBatchDirty = (_batch: Batch | null, level: 0 | 1, lvlData: TreeBatchLevelData) => {
      dirtyShadowMask |= 1 << level;
      for (const sp of lvlData.bySpecies) dirtyTrees.add(`${level}:${sp.species}`);
    };

    for (const [level, d] of this.felled) markBatchDirty(null, level, d);
    this.felled.length = 0;

    if (++this.frame % 30 === 0) {
      // The ground is drawn finer as the aircraft comes nearer, up to a few metres off the plain map.
      for (const batch of this.batches.values()) {
        for (const level of [0, 1] as const) {
          const d = batch.data[level];
          if (!d || !batch.visible[level]) continue;
          let moved = false;
          for (const t of d.lying) moved = this.lay(t) || moved;
          if (moved) markBatchDirty(null, level, d);
        }
      }
    }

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
          const dxRaw = bx - cx;
          const dyRaw = by - cy;
          const d = Math.hypot(Math.max(Math.abs(dxRaw) - BATCH_M / 2, 0), Math.max(Math.abs(dyRaw) - BATCH_M / 2, 0));
          if (d > farM * 1.1) continue;
          const inView = sector ? isBatchInViewSector(dxRaw, dyRaw, BATCH_M * 0.72, sector.fwdE, sector.fwdN, 550) : true;
          const dFar = Math.hypot(Math.abs(dxRaw) + BATCH_M / 2, Math.abs(dyRaw) + BATCH_M / 2);
          const id = `${key}:${i}:${j}`;
          let batch = this.batches.get(id);
          if (!batch) {
            batch = { tx, ty, c0: i * TREE_BATCH_CELLS, r0: j * TREE_BATCH_CELLS, cx: bx, cy: by, data: [null, null], visible: [false, false], empty: [false, false] };
            this.batches.set(id, batch);
          }
          for (const level of [0, 1] as const) {
            if (level === 0 && nearM <= 0) continue;
            const show = inView && (level === 0 ? d < nearM * (batch.visible[0] ? 1.1 : 1) : treeFarLevelWanted(d, dFar, nearM, farM, batch.visible[1]));
            const lvlData = batch.data[level];
            if (!show) {
              if (batch.visible[level] && !batch.empty[level] && lvlData) markBatchDirty(batch, level, lvlData);
              batch.visible[level] = false;
              continue;
            }
            if (batch.empty[level]) continue;
            if (!lvlData) {
              wanted.push({ batch, level, d, field });
              continue;
            }
            if (!batch.visible[level]) {
              batch.visible[level] = true;
              markBatchDirty(batch, level, lvlData);
            }
            drawn += lvlData.bySpecies.length;
            trees += lvlData.totalCount;
            for (const sp of lvlData.bySpecies) {
              if (level === 0 && this.close) break;
              const pool = this.treePools.get(`${level}:${sp.species}`);
              const tris = pool ? pool.tris : trianglesOf(treeGeometry(sp.species, level, this.profile.treeRich, this.theme.id));
              triangles += sp.count * tris;
            }
          }
        }
      }
    }
    wanted.sort((a, b) => a.d - b.d);
    for (let k = 0; k < wanted.length && k < maxNew; k++) {
      if (tStart > 0 && k > 0 && performance.now() - tStart > budgetMs) break;
      const { batch, level, field } = wanted[k]!;
      const lvlData = this.fillData(batch, level, field);
      batch.data[level] = lvlData;
      batch.empty[level] = lvlData.totalCount === 0;
      batch.visible[level] = lvlData.totalCount > 0;
      if (lvlData.totalCount > 0) markBatchDirty(batch, level, lvlData);
      drawn += lvlData.bySpecies.length;
      trees += lvlData.totalCount;
      for (const sp of lvlData.bySpecies) {
        if (level === 0 && this.close) break;
        const pool = this.ensureTreePool(level, sp.species, sp.count);
        triangles += sp.count * pool.tris;
      }
    }

    // Give back batches that are well out of range (their ground-cover map may also have been dropped).
    for (const [id, batch] of this.batches) {
      const d = Math.hypot(cx - batch.cx, cy - batch.cy);
      if (d > farM * 1.8 + BATCH_M || !this.fields.has(batch.ty * g.nx + batch.tx)) {
        for (const level of [0, 1] as const) {
          const lvlData = batch.data[level];
          if (batch.visible[level] && !batch.empty[level] && lvlData) markBatchDirty(batch, level, lvlData);
        }
        this.drop(batch, 0);
        this.drop(batch, 1);
        this.batches.delete(id);
      }
    }
    if (rebuildAll || dirtyTrees.size > 0 || dirtyShadowMask !== 0) {
      this.rebuildPools(this.poolOriginX, this.poolOriginY, rebuildAll ? null : dirtyTrees, dirtyShadowMask);
    }
    if (this.close && this.handover) {
      const height = Math.max(0, (camera.y ?? 0) - meshHeightAt(g, (x, y) => this.sim.groundHeight(x, y), cx, cy));
      this.handover.height.value = height;
      const changed = rebuildAll || [...dirtyTrees].some((k) => k.startsWith('0:'));
      this.close.update([...this.standsNear(cx, cy)], cx, cy, height, camFwd ? { e: camFwd.x, n: -camFwd.z } : null, this.poolOriginX, this.poolOriginY, changed);
      triangles += this.close.triangles;
    }
    this.stat = { batches: this.batches.size, drawn, trees, triangles };
  }

  private *standsNear(x: number, y: number): Generator<Stand> {
    const reach = BATCH_M / 2 + this.profile.treeNearM + 100;
    for (const b of this.batches.values()) if (b.visible[0] && b.data[0] && Math.abs(b.cx - x) < reach && Math.abs(b.cy - y) < reach) yield* b.data[0].bySpecies;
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
