// Rock shapes made in code: weathered basalt blocks, lava blocks and low slabs for the ground cover.
//
// A rock starts as a ball. Flat cuts from many directions take pieces off it, which leaves the broad faces, worn edges and undercut foot of a
// frost-split block; a little noise then roughens the faces. The normals are blended between the smooth surface and the flat faces, so a rock
// shows edges without looking like a cut gem. All shapes are 1 m wide and stand with their foot at y = -0.24, so they sink into the ground.
import { BufferAttribute, BufferGeometry, IcosahedronGeometry, Vector3 } from 'three';

export type RockKind = 'block' | 'lava' | 'slab';

export interface RockShape {
  kind: RockKind;
  seed: number;
}

/** The shapes the ground cover mixes. Which one a rock gets depends on its place, so a boulder field never repeats one outline. */
export const ROCK_SHAPES: readonly RockShape[] = [
  { kind: 'block', seed: 11 },
  { kind: 'slab', seed: 29 },
  { kind: 'lava', seed: 47 },
];

/** Repeatable random numbers 0 to 1. */
export function shapeRandom(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Smooth 3D noise, -1 to 1: a few sine waves in random directions, enough for a shape a metre across. */
function lumps(rand: () => number, waves: number, frequency: number): (p: Vector3) => number {
  const w = Array.from({ length: waves }, () => {
    const d = new Vector3(rand() - 0.5, rand() - 0.5, rand() - 0.5).normalize().multiplyScalar(frequency * (0.7 + 0.6 * rand()));
    return { d, phase: rand() * Math.PI * 2 };
  });
  return (p) => w.reduce((sum, { d, phase }) => sum + Math.sin(p.dot(d) + phase), 0) / Math.sqrt(waves * 2);
}

const KINDS: Record<RockKind, { cuts: number; depth: [number, number]; rough: number; height: number; faceted: number; detail: number }> = {
  // Frost-split basalt: broad faces, clear edges.
  block: { cuts: 13, depth: [0.60, 0.88], rough: 0.028, height: 1.0, faceted: 0.62, detail: 3 },
  // A flat piece of a lava flow or bedrock showing through.
  slab: { cuts: 11, depth: [0.66, 0.92], rough: 0.035, height: 0.74, faceted: 0.5, detail: 3 },
  // Rubbly lava: no broad faces, pitted all over.
  lava: { cuts: 7, depth: [0.76, 0.95], rough: 0.095, height: 0.92, faceted: 0.35, detail: 3 },
};

/** Non-indexed triangles with position, normal and colour: rgb = shade in hollows and near the ground, a = how much snow lies there. */
export function buildRockShape({ kind, seed }: RockShape, detail = KINDS[kind].detail): BufferGeometry {
  const k = KINDS[kind];
  const rand = shapeRandom(seed * 7919);
  const cuts = Array.from({ length: k.cuts }, () => {
    const n = new Vector3(rand() * 2 - 1, (rand() * 2 - 1) * 0.75, rand() * 2 - 1).normalize();
    return { n, d: k.depth[0] + (k.depth[1] - k.depth[0]) * rand() };
  });
  // Every rock has a top that is nearly flat but tilted.
  cuts.push({ n: new Vector3((rand() - 0.5) * 0.7, 1, (rand() - 0.5) * 0.7).normalize(), d: k.depth[0] });
  const coarse = lumps(rand, 5, 3.2);
  const fine = lumps(rand, 7, 9.5);
  const stretch = { x: 1, z: 0.72 + 0.22 * rand() };

  const radius = (dir: Vector3): number => {
    let r = 1;
    for (const { n, d } of cuts) {
      const c = n.dot(dir);
      if (c > 0.05) r = Math.min(r, d / c);
    }
    return r * (1 + k.rough * (coarse(dir) * 1.3 + fine(dir) * 0.7));
  };
  const shape = (dir: Vector3, out: Vector3): Vector3 => {
    const r = radius(dir);
    const y = dir.y * r;
    return out.set(dir.x * r * 0.5 * stretch.x, y < 0 ? y * 0.3 : y * k.height, dir.z * r * 0.5 * stretch.z);
  };

  const ball = new IcosahedronGeometry(1, detail);
  const base = ball.index ? ball.toNonIndexed() : ball;
  const pos = base.getAttribute('position') as BufferAttribute;
  const n = pos.count;
  const smooth = new Float32Array(n * 3);
  const dir = new Vector3();
  const [p, a, b, t, u] = [new Vector3(), new Vector3(), new Vector3(), new Vector3(), new Vector3()];
  const dirs = new Float32Array(pos.array as Float32Array);
  for (let i = 0; i < n; i++) {
    dir.set(dirs[i * 3]!, dirs[i * 3 + 1]!, dirs[i * 3 + 2]!).normalize();
    shape(dir, p);
    // The smooth normal, from two points a little to the side on the same surface.
    t.set(Math.abs(dir.y) > 0.9 ? 1 : 0, Math.abs(dir.y) > 0.9 ? 0 : 1, 0).cross(dir).normalize();
    u.crossVectors(dir, t);
    shape(a.copy(dir).addScaledVector(t, 0.09).normalize(), a).sub(p);
    shape(b.copy(dir).addScaledVector(u, 0.09).normalize(), b).sub(p);
    a.cross(b).normalize();
    if (a.dot(dir) < 0) a.negate();
    a.toArray(smooth, i * 3);
    pos.setXYZ(i, p.x, p.y, p.z);
  }
  base.deleteAttribute('uv');
  base.computeVertexNormals(); // flat: the triangles share no corners
  const nrm = base.getAttribute('normal') as BufferAttribute;
  const col = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    a.fromArray(smooth, i * 3);
    b.fromBufferAttribute(nrm, i);
    a.lerp(b, k.faceted).normalize();
    nrm.setXYZ(i, a.x, a.y, a.z);
    const y = pos.getY(i);
    dir.set(dirs[i * 3]!, dirs[i * 3 + 1]!, dirs[i * 3 + 2]!).normalize();
    const hollow = Math.min(1, Math.max(0, 0.5 + 0.5 * coarse(dir)));
    const ground = Math.min(1, Math.max(0, (y + 0.1) / 0.5));
    const shade = (0.45 + 0.55 * ground) * (0.8 + 0.2 * hollow);
    col[i * 4] = shade;
    col[i * 4 + 1] = shade;
    col[i * 4 + 2] = shade;
    // Snow lies on what faces up, and drifts up around the foot.
    const lies = Math.min(1, Math.max(0, (a.y - 0.42) / 0.38));
    col[i * 4 + 3] = Math.max(lies, 0.55 * Math.min(1, Math.max(0, (0.12 - y) / 0.2)));
  }
  base.setAttribute('color', new BufferAttribute(col, 4));
  base.computeBoundingSphere();
  return base;
}
