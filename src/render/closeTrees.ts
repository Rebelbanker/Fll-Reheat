import { type BufferGeometry, type Group, InstancedBufferGeometry, InstancedInterleavedBuffer, InterleavedBufferAttribute, Mesh } from 'three';
import type { MeshStandardNodeMaterial } from 'three/webgpu';
import { treeRoll } from '../world/treeFall';
import type { Species } from '../world/trees';
import { BAKED_VARIANTS, bakedTree, triangles, type BakedKind } from './bakedTrees';
import type { TreeRung } from './treeMaterial';

// The grown trees (bakedTrees.ts) within the near level's reach: every spray of leaves within `closeM`, a lighter model of the same tree from
// there to `midM`, and the plainest one from there out. worldTrees.ts plants them and fells them to bombs; the shader hides a tree at one
// level where the next one shows it (treeMaterial.ts). Only the trees in reach and roughly in view are handed to the graphics chip, picked
// again each time the camera has moved a little: few metres for the two close levels, more for the outer one, which holds many more trees.

/** One species of one square of woodland, as worldTrees.ts keeps it. */
export interface Stand { species: Species; count: number; matrices: Float32Array; colors: Float32Array; inst: Float32Array }

/** `lit` draws the trees; `depth` draws them into the depth buffer first (see treeMaterial.ts). */
export type RungMaterials = Record<TreeRung, { lit: MeshStandardNodeMaterial; depth: MeshStandardNodeMaterial }>;

interface Pool { meshes: Mesh[]; geo: InstancedBufferGeometry; data: InstancedInterleavedBuffer; cap: number; n: number; tris: number }

/** Per tree: its matrix, its colour, and x, -y and height for the shader. */
const STRIDE = 22;
/** Room for this many trees of one shape to start with; a pool that overflows doubles. */
const ROOM: Record<TreeRung, number> = { close: 512, mid: 2048, near: 4096 };
const BUCKET_M = 50;
/** Trees farther off than this are left out when they stand more than 70 degrees off the view (the widest view is well inside that). */
const BEHIND_M = 45;
const COS_VIEW = Math.cos((70 * Math.PI) / 180);
/** For this many frames every pool is drawn, empty or not, so that the graphics chip has all it needs before the aircraft moves. */
const WARM_FRAMES = 3;

/** The levels that are picked together, and how far the camera may move before that is done again. */
interface Ring { rungs: readonly TreeRung[]; stepM: number; at: { x: number; y: number; h: number; fx: number; fy: number } }
const ring = (stepM: number, ...rungs: TreeRung[]): Ring => ({ rungs, stepM, at: { x: Number.NaN, y: 0, h: 0, fx: 0, fy: 0 } });

export class CloseTrees {
  private pools = new Map<string, Pool>();
  private buckets = new WeakMap<Stand, Map<number, number[]>>();
  private rings = [ring(14, 'close', 'mid'), ring(60, 'near')];
  /** Frames drawn since the start. */
  private warm = 0;
  drawn = 0;
  triangles = 0;

  constructor(
    private group: Group,
    private materials: RungMaterials,
    private kinds: Record<Species, BakedKind>,
    readonly closeM: number,
    readonly midM: number,
    readonly nearM: number,
  ) {
    for (const kind of new Set(Object.values(kinds))) {
      for (const rung of ['close', 'mid', 'near'] as const) for (let v = 0; v < BAKED_VARIANTS; v++) this.pools.set(`${rung}:${kind}:${v}`, this.make(bakedTree(kind, rung, v)!, rung, ROOM[rung]));
    }
    [...this.pools.values()][0]!.meshes[0]!.onBeforeRender = () => { this.warm++; };
  }

  private make(src: BufferGeometry, rung: TreeRung, cap: number): Pool {
    const geo = new InstancedBufferGeometry();
    for (const name of ['position', 'normal', 'color', 'uv']) geo.setAttribute(name, src.getAttribute(name));
    geo.setIndex(src.index);
    geo.boundingSphere = src.boundingSphere;
    geo.instanceCount = 0;
    const data = new InstancedInterleavedBuffer(new Float32Array(cap * STRIDE), STRIDE, 1);
    for (let k = 0; k < 4; k++) geo.setAttribute(`aM${k}`, new InterleavedBufferAttribute(data, 4, k * 4));
    geo.setAttribute('aTint', new InterleavedBufferAttribute(data, 3, 16));
    geo.setAttribute('aTreeInst', new InterleavedBufferAttribute(data, 3, 19));
    const { lit, depth } = this.materials[rung];
    const meshes = [lit, depth].map((material) => {
      const mesh = new Mesh(geo, material);
      mesh.frustumCulled = false;
      mesh.visible = false;
      if (material === depth) mesh.renderOrder = -10; // before everything else, so that the ground behind the trees is not lit for nothing either
      this.group.add(mesh);
      return mesh;
    });
    return { meshes, geo, data, cap, n: 0, tris: triangles(src) };
  }

  private bucketsOf(s: Stand): Map<number, number[]> {
    let b = this.buckets.get(s);
    if (!b) {
      b = new Map();
      for (let i = 0; i < s.count; i++) {
        const k = Math.floor(s.inst[i * 3]! / BUCKET_M) * 65536 + Math.floor(-s.inst[i * 3 + 1]! / BUCKET_M);
        const list = b.get(k);
        if (list) list.push(i);
        else b.set(k, [i]);
      }
      this.buckets.set(s, b);
    }
    return b;
  }

  /** `height` = the camera over the ground; `fwd` = where it looks (east, north), its length less than 1 when it looks up or down; `ox`, `oy` = the origin the pools are drawn from. */
  update(stands: readonly Stand[], x: number, y: number, height: number, fwd: { e: number; n: number } | null, ox: number, oy: number, dirty: boolean): void {
    const level = fwd ? Math.hypot(fwd.e, fwd.n) : 0;
    const aimed = level > 0.75; // looking steeply down, trees on every side are in view
    const fx = aimed ? fwd!.e / level : 0;
    const fy = aimed ? fwd!.n / level : 0;
    const warming = this.warm < WARM_FRAMES;
    for (const r of this.rings) {
      const a = r.at;
      const turned = aimed ? fx * a.fx + fy * a.fy < 0.985 : a.fx !== 0 || a.fy !== 0;
      if (!dirty && !turned && !warming && Math.hypot(x - a.x, y - a.y, height - a.h) < r.stepM) continue;
      r.at = { x, y, h: height, fx, fy };
      this.pick(r, stands, ox, oy);
    }
  }

  private pick(r: Ring, stands: readonly Stand[], ox: number, oy: number): void {
    const { x, y, h, fx, fy } = r.at;
    const outer = r.rungs.includes('near');
    const margin = r.stepM + 4;
    const reach = outer ? this.nearM + margin : Math.sqrt(Math.max(0, (this.midM + margin) ** 2 - h * h));
    const behind = Math.max(BEHIND_M, h * 0.5);
    const aimed = fx !== 0 || fy !== 0;
    const seen = (dx: number, dy: number, slack: number): boolean => {
      const flat = Math.hypot(dx, dy);
      return flat < reach + slack && (!aimed || flat < behind + slack || dx * fx + dy * fy > flat * COS_VIEW - slack);
    };
    const pools = () => [...this.pools].filter(([key]) => r.rungs.some((rung) => key.startsWith(`${rung}:`))).map(([, p]) => p);
    for (const p of pools()) p.n = 0;
    if (reach > 0) {
      const [c0, c1, r0, r1] = [x - reach, x + reach, y - reach, y + reach].map((v) => Math.floor(v / BUCKET_M)) as [number, number, number, number];
      for (let c = c0; c <= c1; c++) {
        for (let row = r0; row <= r1; row++) {
          if (!seen((c + 0.5) * BUCKET_M - x, (row + 0.5) * BUCKET_M - y, BUCKET_M * 0.71)) continue;
          for (const s of stands) {
            const list = this.bucketsOf(s).get(c * 65536 + row);
            if (!list) continue;
            for (const i of list) {
              const tx = s.inst[i * 3]!;
              const ty = -s.inst[i * 3 + 1]!;
              if (!seen(tx - x, ty - y, 0) || (s.matrices[i * 16 + 4] === 0 && s.matrices[i * 16 + 5] === 0 && s.matrices[i * 16 + 6] === 0)) continue; // not in view, or blown away
              const d = Math.hypot(tx - x, ty - y, h);
              const variant = Math.floor(treeRoll(tx, ty) * BAKED_VARIANTS);
              if (outer) {
                if (d > this.midM * 0.85 - margin) this.put('near', s, i, variant, ox, oy);
                continue;
              }
              if (d < this.closeM + margin) this.put('close', s, i, variant, ox, oy);
              if (d > this.closeM * 0.8 - margin && d < this.midM + margin) this.put('mid', s, i, variant, ox, oy);
            }
          }
        }
      }
    }
    for (const p of pools()) {
      const warming = this.warm < WARM_FRAMES && p.n === 0;
      if (warming) p.data.array.fill(0, 0, STRIDE); // one tree of no size
      p.geo.instanceCount = warming ? 1 : p.n;
      for (const m of p.meshes) {
        m.visible = p.n > 0 || warming;
        m.position.set(ox, 0, -oy);
      }
      if (!p.geo.instanceCount) continue;
      p.data.clearUpdateRanges();
      p.data.addUpdateRange(0, p.geo.instanceCount * STRIDE);
      p.data.needsUpdate = true;
    }
    this.drawn = 0;
    this.triangles = 0;
    for (const p of this.pools.values()) {
      this.drawn += p.n;
      this.triangles += p.n * p.tris * p.meshes.length;
    }
  }

  private put(rung: TreeRung, s: Stand, i: number, variant: number, ox: number, oy: number): void {
    const key = `${rung}:${this.kinds[s.species]}:${variant}`;
    let p = this.pools.get(key)!;
    if (p.n === p.cap) {
      const q = this.make(p.geo, rung, p.cap * 2);
      (q.data.array as Float32Array).set(p.data.array);
      q.n = p.n;
      this.group.remove(...p.meshes);
      p.geo.dispose();
      this.pools.set(key, q);
      p = q;
    }
    const a = p.data.array as Float32Array;
    const o = p.n * STRIDE;
    for (let k = 0; k < 16; k++) a[o + k] = s.matrices[i * 16 + k]!;
    a[o + 12]! -= ox;
    a[o + 14]! += oy;
    for (let k = 0; k < 3; k++) {
      a[o + 16 + k] = s.colors[i * 3 + k]!;
      a[o + 19 + k] = s.inst[i * 3 + k]!;
    }
    p.n++;
  }
}
