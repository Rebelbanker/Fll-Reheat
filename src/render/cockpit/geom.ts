import {
  BufferGeometry, CylinderGeometry, Float32BufferAttribute, Group, Matrix4, Mesh, MeshBasicMaterial, Quaternion, Vector3, BoxGeometry,
  type Material,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

// Small geometry helpers for the cockpit. Everything in the cockpit is laid out in the "eye frame": the origin is the
// pilot's design eye point, x to the right, y up, and forward is -z (the way a three.js camera looks). Positions are
// written P(x, y, d) with d the distance AHEAD of the eye, which reads naturally ("the panel is 0.8 m ahead").

export const P = (x: number, y: number, d: number): Vector3 => new Vector3(x, y, -d);

/** Copies of static parts, merged into one mesh per material when the cockpit is finished (fewer draw calls). */
export class Collector {
  private parts = new Map<Material, BufferGeometry[]>();

  add(geo: BufferGeometry, mat: Material, matrix?: Matrix4): void {
    const g = geo.index ? geo.toNonIndexed() : geo.clone();
    if (!g.getAttribute('uv')) g.setAttribute('uv', new Float32BufferAttribute(new Float32Array((g.getAttribute('position').count) * 2), 2));
    if (!g.getAttribute('normal')) g.computeVertexNormals();
    for (const name of Object.keys(g.attributes)) if (name !== 'position' && name !== 'normal' && name !== 'uv') g.deleteAttribute(name);
    if (matrix) g.applyMatrix4(matrix);
    g.groups = [];
    const list = this.parts.get(mat) ?? [];
    list.push(g);
    this.parts.set(mat, list);
  }

  build(castShadow = true, receiveShadow = true): Group {
    const group = new Group();
    for (const [mat, geos] of this.parts) {
      const merged = mergeGeometries(geos, false);
      if (!merged) continue;
      const mesh = new Mesh(merged, mat);
      mesh.castShadow = castShadow;
      mesh.receiveShadow = receiveShadow;
      group.add(mesh);
    }
    this.parts.clear();
    return group;
  }
}

/** A flat-shaded surface through rows of points (each row the same length). Faces point towards the side given by the
 *  winding: with rows running "down" and points running "right", the front is towards the viewer. */
export function grid(rows: Vector3[][], uvs?: Array<Array<[number, number]>>): BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  const push = (r: number, c: number) => {
    const p = rows[r]![c]!;
    pos.push(p.x, p.y, p.z);
    const t = uvs?.[r]?.[c] ?? [c / Math.max(1, rows[0]!.length - 1), 1 - r / Math.max(1, rows.length - 1)];
    uv.push(t[0], t[1]);
  };
  for (let r = 0; r + 1 < rows.length; r++) {
    for (let c = 0; c + 1 < rows[r]!.length; c++) {
      push(r, c); push(r + 1, c); push(r + 1, c + 1);
      push(r, c); push(r + 1, c + 1); push(r, c + 1);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  return g;
}

/** A quad a-b-c-d (counter-clockwise seen from the front). */
export const quad = (a: Vector3, b: Vector3, c: Vector3, d: Vector3): BufferGeometry => grid([[d, c], [a, b]]);

/** A polygon fan from its first point (convex outlines only), counter-clockwise seen from the front. */
export function fan(points: Vector3[]): BufferGeometry {
  const pos: number[] = [];
  for (let i = 1; i + 1 < points.length; i++) {
    for (const p of [points[0]!, points[i]!, points[i + 1]!]) pos.push(p.x, p.y, p.z);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}

const tmpQ = new Quaternion();
const yAxis = new Vector3(0, 1, 0);

/** Matrix for an object at `pos`, turned so its local +y points along `dir`, then spun about that axis so local +z leans towards `toward`. */
export function alongMatrix(pos: Vector3, dir: Vector3, toward?: Vector3): Matrix4 {
  const y = dir.clone().normalize();
  let z = toward ? toward.clone().sub(y.clone().multiplyScalar(toward.dot(y))) : new Vector3();
  if (!toward || z.lengthSq() < 1e-8) {
    tmpQ.setFromUnitVectors(yAxis, y);
    return new Matrix4().compose(pos, tmpQ, new Vector3(1, 1, 1));
  }
  z = z.normalize();
  const x = new Vector3().crossVectors(y, z).normalize();
  return new Matrix4().makeBasis(x, y, z).setPosition(pos);
}

/** A rectangular beam from a to b, `w` wide and `t` thick; its thickness lies along `normal` (projected square to the beam). */
export function beam(a: Vector3, b: Vector3, w: number, t: number, normal: Vector3): { geo: BufferGeometry; matrix: Matrix4 } {
  const dir = b.clone().sub(a);
  const len = dir.length();
  const geo = new BoxGeometry(w, len, t);
  return { geo, matrix: alongMatrix(a.clone().add(b).multiplyScalar(0.5), dir, normal) };
}

/** Beams along a polyline (joints overlap slightly so there are no gaps). */
export function beamPath(c: Collector, pts: Vector3[], w: number, t: number, normalAt: (i: number) => Vector3, mat: Material, overlap = 0.012): void {
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const dir = b.clone().sub(a).normalize();
    const { geo, matrix } = beam(a.clone().addScaledVector(dir, -overlap), b.clone().addScaledVector(dir, overlap), w, t, normalAt(i));
    c.add(geo, mat, matrix);
  }
}

/** A cylinder (or cone) whose axis runs from `base` along `dir` for `h`. */
export function cylinderAlong(base: Vector3, dir: Vector3, h: number, r0: number, r1 = r0, seg = 14): { geo: BufferGeometry; matrix: Matrix4 } {
  const d = dir.clone().normalize();
  const geo = new CylinderGeometry(r1, r0, h, seg);
  return { geo, matrix: alongMatrix(base.clone().addScaledVector(d, h / 2), d) };
}

/** Linear interpolation of a table of [x, y] pairs sorted by x, clamped at the ends. */
export function interp(table: ReadonlyArray<readonly [number, number]>, x: number): number {
  if (x <= table[0]![0]) return table[0]![1];
  for (let i = 1; i < table.length; i++) {
    const [x1, y1] = table[i]!;
    if (x <= x1) {
      const [x0, y0] = table[i - 1]!;
      return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
    }
  }
  return table[table.length - 1]![1];
}

export interface OcclusionBox {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  z0: number;
  z1: number;
}

/**
 * Merges conservative inset axis-aligned boxes into a single-draw-call cockpit Early-Z occlusion hull
 * in the cockpit eye frame.
 */
export function buildInsetOcclusionHull(boxes: readonly OcclusionBox[]): Group {
  const hull = new Group();
  hull.name = 'cockpit-occlusion-hull';
  const placeholderMat = new MeshBasicMaterial({ colorWrite: false });
  const c = new Collector();
  for (const b of boxes) {
    const geo = new BoxGeometry(b.x1 - b.x0, b.y1 - b.y0, b.z1 - b.z0);
    const m = new Matrix4().makeTranslation((b.x0 + b.x1) * 0.5, (b.y0 + b.y1) * 0.5, (b.z0 + b.z1) * 0.5);
    c.add(geo, placeholderMat, m);
  }
  const built = c.build(false, false);
  for (const child of built.children) {
    child.frustumCulled = false;
    hull.add(child);
  }
  placeholderMat.dispose();
  return hull;
}
