import { BufferAttribute, BufferGeometry, Color, Group, InstancedBufferAttribute, InstancedMesh, MeshLambertMaterial } from 'three';
import type { World } from '../sim';
import { LC_CELLS, LC_CELL_M, type LandCoverField } from '../world/landcover';
import type { LoadedWorld } from '../world/loadWorld';
import { meshHeightAt } from '../world/tileMesh';
import { TREE_STRIDE, plantTrees, type TreePlan } from '../world/trees';

// Trees where Iceland has forests: birch and willow woods, and the planted spruce, pine and larch. Placement comes from the ground-cover
// map (src/world/trees.ts). They are drawn in instanced batches of 1.6 km squares, like the buildings, at two densities: dense and
// detailed close to the aircraft, sparse with bigger crowns farther out. Beyond the far range the forest is only colour on the ground
// (the satellite photo and the ground shader's forest class), which at that distance reads the same.

/** Dense trees within this distance of the aircraft. */
export const TREE_NEAR_M = 800;
/** Sparse, larger trees from the near range out to here. */
export const TREE_FAR_M = 3000;
/** A batch is a 80 x 80 cell (1.6 km) square of a tile. */
export const TREE_BATCH_CELLS = 80;
const BATCH_M = TREE_BATCH_CELLS * LC_CELL_M;
const PER_SIDE = LC_CELLS / TREE_BATCH_CELLS;

type Species = 0 | 1; // 0 conifer, 1 broadleaved

/** A spruce. Near: two flared cones stacked. Far: one plain cone. Base on y = 0, height 1, width 1 (diameter at the lowest tier). */
function coniferGeometry(near: boolean): BufferGeometry {
  const pos: number[] = [];
  const col: number[] = [];
  const sides = near ? 6 : 5;
  const tier = (y0: number, y1: number, r0: number, r1: number, shade0: number, shade1: number) => {
    for (let i = 0; i < sides; i++) {
      const a0 = (i / sides) * Math.PI * 2;
      const a1 = ((i + 1) / sides) * Math.PI * 2;
      const p = (y: number, r: number, a: number): [number, number, number] => [Math.cos(a) * r, y, Math.sin(a) * r];
      // Outward-facing triangles (counter-clockwise seen from outside); a tier that ends in a point needs only one triangle.
      const quad = [p(y0, r0, a0), p(y0, r0, a1), p(y1, r1, a1), p(y1, r1, a0)] as const;
      const sh = [shade0, shade0, shade1, shade1];
      const tri = r1 === 0 ? [0, 3, 1] : [0, 2, 1, 0, 3, 2];
      for (const t of tri) {
        pos.push(...quad[t]!);
        col.push(sh[t]!, sh[t]!, sh[t]!);
      }
    }
  };
  if (near) {
    tier(0.0, 0.62, 0.5, 0.2, 0.55, 0.95);
    tier(0.38, 1.0, 0.36, 0.0, 0.7, 1.0);
  } else {
    tier(0.0, 1.0, 0.5, 0.0, 0.6, 1.0);
  }
  return finish(pos, col);
}

/**
 * A birch or willow. Near: a short dark trunk under a rounded crown. Far: a plain double cone (a diamond). Base on y = 0, height 1,
 * crown width 1.
 */
function broadGeometry(near: boolean): BufferGeometry {
  const pos: number[] = [];
  const col: number[] = [];
  const add = (p: [number, number, number], s: number) => {
    pos.push(...p);
    col.push(s, s, s);
  };
  const ring = (y: number, r: number, sides: number): Array<[number, number, number]> =>
    Array.from({ length: sides }, (_, i) => [Math.cos((i / sides) * Math.PI * 2) * r, y, Math.sin((i / sides) * Math.PI * 2) * r]);
  /** Joins two rings with a band of triangles (outward-facing). */
  const band = (a: Array<[number, number, number]>, sa: number, b: Array<[number, number, number]>, sb: number) => {
    const n = a.length;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      add(a[i]!, sa); add(a[j]!, sa); add(b[j]!, sb);
      add(a[i]!, sa); add(b[j]!, sb); add(b[i]!, sb);
    }
  };
  if (near) {
    const sides = 6;
    // Trunk: a thin dark prism up into the crown.
    band(ring(0, 0.05, 4), 0.25, ring(0.4, 0.05, 4), 0.25);
    const rings = [
      { pts: ring(0.28, 0.28, sides), shade: 0.5 },
      { pts: ring(0.46, 0.5, sides), shade: 0.8 },
      { pts: ring(0.7, 0.46, sides), shade: 1.0 },
      { pts: ring(0.9, 0.22, sides), shade: 1.0 },
    ];
    for (let k = 0; k < rings.length - 1; k++) band(rings[k]!.pts, rings[k]!.shade, rings[k + 1]!.pts, rings[k + 1]!.shade);
    const top = rings[3]!;
    for (let i = 0; i < sides; i++) {
      const j = (i + 1) % sides;
      add(top.pts[i]!, 1.0); add(top.pts[j]!, 1.0); add([0, 1, 0], 1.05);
    }
    const bottom = rings[0]!;
    for (let i = 0; i < sides; i++) {
      const j = (i + 1) % sides;
      add(bottom.pts[j]!, 0.35); add(bottom.pts[i]!, 0.35); add([0, 0.2, 0], 0.3);
    }
  } else {
    const mid = ring(0.45, 0.5, 5);
    for (let i = 0; i < 5; i++) {
      const j = (i + 1) % 5;
      add(mid[i]!, 0.8); add(mid[j]!, 0.8); add([0, 1, 0], 1.05);
      add(mid[j]!, 0.5); add(mid[i]!, 0.5); add([0, 0.1, 0], 0.4);
    }
  }
  return finish(pos, col);
}

function finish(pos: number[], col: number[]): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('color', new BufferAttribute(new Float32Array(col), 3));
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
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
  /** Indexed [level][species]: level 0 is the detailed near set, level 1 the plain far set. */
  private geometries: [[BufferGeometry, BufferGeometry], [BufferGeometry, BufferGeometry]] = [
    [coniferGeometry(true), broadGeometry(true)],
    [coniferGeometry(false), broadGeometry(false)],
  ];
  private material = new MeshLambertMaterial({ vertexColors: true });
  private batches = new Map<string, Batch>();
  private tint: [Color, Color, Color, Color] = [new Color('#173d22'), new Color('#24562b'), new Color('#3d6528'), new Color('#6a8a35')];
  private stat: TreeStats = { batches: 0, drawn: 0, trees: 0, triangles: 0 };

  /** `fields` is the terrain's table of decoded ground-cover maps (it fills and empties as the aircraft moves). */
  constructor(private data: LoadedWorld, private sim: World, private fields: Map<number, LandCoverField>) {
  }

  private fill(batch: Batch, level: 0 | 1, field: LandCoverField): InstancedMesh[] {
    const g = this.data.grid;
    const { tx, ty } = batch;
    const west = g.west(tx);
    const north = g.north(ty);
    const plan: TreePlan = plantTrees(field, tx, ty, batch.c0, batch.r0, TREE_BATCH_CELLS, level);
    const smooth = (x: number, y: number) => this.sim.groundHeight(x, y);
    const out: InstancedMesh[] = [];
    const make = (species: Species, buf: Float32Array, n: number) => {
      if (n === 0) return;
      const mesh = new InstancedMesh(this.geometries[level]![species], this.material, n);
      mesh.userData.tris = this.geometries[level]![species].getAttribute('position').count / 3;
      const m = mesh.instanceMatrix.array as Float32Array;
      const colours = new Float32Array(n * 3);
      const c = new Color();
      for (let i = 0; i < n; i++) {
        const o = i * TREE_STRIDE;
        const x = west + buf[o]!;
        const y = north - buf[o + 1]!;
        const h = buf[o + 2]!;
        const w = buf[o + 3]!;
        const yaw = buf[o + 4]!;
        const cs = Math.cos(yaw);
        const sn = Math.sin(yaw);
        const ground = meshHeightAt(g, smooth, x, y);
        const k = i * 16;
        m[k] = cs * w; m[k + 1] = 0; m[k + 2] = -sn * w; m[k + 3] = 0;
        m[k + 4] = 0; m[k + 5] = h; m[k + 6] = 0; m[k + 7] = 0;
        m[k + 8] = sn * w; m[k + 9] = 0; m[k + 10] = cs * w; m[k + 11] = 0;
        m[k + 12] = x - batch.cx; m[k + 13] = ground - 0.4; m[k + 14] = -(y - batch.cy); m[k + 15] = 1;
        const t = buf[o + 5]!;
        if (species === 0) c.copy(this.tint[0]).lerp(this.tint[1], t * 0.8);
        else c.copy(this.tint[2]).lerp(this.tint[3], t);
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
    };
    make(0, plan.conifer, plan.nConifer);
    make(1, plan.broad, plan.nBroad);
    return out;
  }

  private drop(batch: Batch, level: 0 | 1): void {
    const list = batch.meshes[level];
    if (!list) return;
    for (const m of list) {
      this.group.remove(m);
      m.dispose();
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
    const reach = TREE_FAR_M + BATCH_M;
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
          if (d > TREE_FAR_M * 1.1) continue;
          const id = `${key}:${i}:${j}`;
          let batch = this.batches.get(id);
          if (!batch) {
            batch = { tx, ty, c0: i * TREE_BATCH_CELLS, r0: j * TREE_BATCH_CELLS, cx: bx, cy: by, meshes: [null, null], visible: [false, false], empty: [false, false] };
            this.batches.set(id, batch);
          }
          for (const level of [0, 1] as const) {
            // Dense level only close; sparse level from a little inside the near range outwards, so the change is not a hard line.
            const show = level === 0 ? d < TREE_NEAR_M * (batch.visible[0] ? 1.1 : 1) : d > TREE_NEAR_M * 0.8 && d < TREE_FAR_M * (batch.visible[1] ? 1.1 : 1);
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
            drawn += list.length;
            for (const m of list) {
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
        drawn++;
        trees += m.count;
        triangles += m.count * (m.userData.tris as number);
      }
    }

    // Give back batches that are well out of range (their ground-cover map may also have been dropped).
    for (const [id, batch] of this.batches) {
      const d = Math.hypot(cx - batch.cx, cy - batch.cy);
      if (d > TREE_FAR_M * 1.8 + BATCH_M || !this.fields.has(batch.ty * g.nx + batch.tx)) {
        this.drop(batch, 0);
        this.drop(batch, 1);
        this.batches.delete(id);
      }
    }
    this.stat = { batches: this.batches.size, drawn, trees, triangles };
  }

  /** Plants everything in range of a point at once. Used before the first frame so the start is not a bare landscape. */
  prime(x: number, y: number): void {
    const camera = { x, z: -y };
    for (let pass = 0; pass < 8; pass++) this.update(camera, 1000);
  }

  stats(): TreeStats {
    return this.stat;
  }
}
