import { BufferAttribute, BufferGeometry } from 'three';
import { SPECIES, type Species } from '../world/trees';
import { ATLAS_UV } from './floraAtlas';
import { bakedTree, type BakedKind } from './bakedTrees';

// The tree models. Each is built from a few dozen triangles, but shaped the way the real tree is, because from a jet the outline and the light-and-dark
// layering are what you read:
//   spruce  - a narrow cone built of drooping whorls of branches, each whorl a jagged ring, light on top and dark underneath
//   pine    - a bare reddish trunk and a few flat tufts of needles high up, an open crown
//   larch   - a softer, more open cone than the spruce
//   birch   - a pale, often forked trunk and a crown of rounded lumps (Iceland's birch is low and many-stemmed)
// The near level also comes in a richer form for the high scenery tier (about 1.5 to 1.7 times the triangles): more layers of branches with more points in each, and
// more lumps in a broadleaf crown, so a tree seen from a few hundred metres has a fuller outline and a less regular one.
// Every model stands on y = 0, is 1 tall and has a crown 1 wide (the instance matrix scales it to the tree: its height, its crown width, its yaw).
// Vertex colour carries the baked shading (ambient occlusion: dark under a branch and deep in the crown, light at the tips and on top). Its fourth
// number says what the vertex is: 1 = foliage (the shader tints it with the tree's own colour), 0 = bark (kept as it is).
// Normals are set by hand, bent upwards and outwards from the crown's centre, so the foliage is lit like a soft mass rather than a faceted gem.

export type TreeLevel = 0 | 1;

export type TreeGeometryBuilder = (level: TreeLevel, rich: boolean) => BufferGeometry;

/**
 * Per-theater tree palette & geometry set mapped onto the 4 fixed `Species` slots (0..3).
 * Swapping a theme replaces models in-place inside `WorldTrees` without creating extra instanced draw-call pools.
 */
export interface TreeBiomeTheme {
  id: string;
  label: string;
  tints: Record<Species, readonly [string, string]>;
  builders: Record<Species, TreeGeometryBuilder>;
  /** The EZ-Tree models that stand in for the near ones once they are loaded (bakedTrees.ts). A theme without them keeps the simple models close up too. */
  baked?: Record<Species, BakedKind>;
  /** The species that stand without leaves: their shadows are thinner. */
  bare?: readonly Species[];
}

/** Triangles of each model: [near, far] per species (exported so tests and the performance budget can see them). `rich` counts the richer near models. */
export function treeModelBudget(rich = false, themeId = 'subarctic'): Record<Species, [number, number]> {
  const out = {} as Record<Species, [number, number]>;
  for (const sp of [SPECIES.spruce, SPECIES.pine, SPECIES.larch, SPECIES.birch] as const) {
    out[sp] = [treeGeometry(sp, 0, rich, themeId).getAttribute('position').count / 3, treeGeometry(sp, 1, false, themeId).getAttribute('position').count / 3];
  }
  return out;
}

/** A small seeded generator so a model is the same every time. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type V3 = [number, number, number];
type V2 = [number, number];

class Builder {
  pos: number[] = [];
  nrm: number[] = [];
  col: number[] = [];
  uv: number[] = [];

  /** One vertex: position, normal (normalised here), shade 0..1, foliage flag, and atlas UV. */
  vert(p: V3, n: V3, shade: number, leaf: 0 | 1, bark: V3 = [0.4, 0.3, 0.22], texUv: V2 = [0.75, 0.25]): void {
    const l = Math.hypot(n[0], n[1], n[2]) || 1;
    this.pos.push(p[0], p[1], p[2]);
    this.nrm.push(n[0] / l, n[1] / l, n[2] / l);
    this.uv.push(texUv[0], texUv[1]);
    if (leaf) this.col.push(shade, shade, shade, 1);
    else this.col.push(bark[0] * shade, bark[1] * shade, bark[2] * shade, 0);
  }

  geometry(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(this.nrm), 3));
    g.setAttribute('color', new BufferAttribute(new Float32Array(this.col), 4));
    g.setAttribute('uv', new BufferAttribute(new Float32Array(this.uv), 2));
    g.computeBoundingSphere();
    return g;
  }
}

const TAU = Math.PI * 2;
const BARK_UV: V2 = [ATLAS_UV.basaltMoss.u0 + 0.1, ATLAS_UV.basaltMoss.v0 + 0.1];

/** A thin tapering prism for a trunk or a stem. Leans from (x0, 0, z0) to (x1, y1, z1). */
function stem(b: Builder, from: V3, to: V3, r0: number, r1: number, sides: number, bark: V3): void {
  const ring = (c: V3, r: number, k: number): V3 => [c[0] + Math.cos((k / sides) * TAU) * r, c[1], c[2] + Math.sin((k / sides) * TAU) * r];
  for (let k = 0; k < sides; k++) {
    const a = ring(from, r0, k);
    const a2 = ring(from, r0, k + 1);
    const c = ring(to, r1, k);
    const c2 = ring(to, r1, k + 1);
    const na: V3 = [Math.cos((k / sides) * TAU), 0.1, Math.sin((k / sides) * TAU)];
    const nb: V3 = [Math.cos(((k + 1) / sides) * TAU), 0.1, Math.sin(((k + 1) / sides) * TAU)];
    // Outward-facing (counter-clockwise seen from outside).
    b.vert(a, na, 0.55, 0, bark, BARK_UV); b.vert(c2, nb, 1, 0, bark, BARK_UV); b.vert(a2, nb, 0.55, 0, bark, BARK_UV);
    b.vert(a, na, 0.55, 0, bark, BARK_UV); b.vert(c, na, 1, 0, bark, BARK_UV); b.vert(c2, nb, 1, 0, bark, BARK_UV);
  }
}

/** A whorl of branches: a jagged ring of `sides` points at height `yRim`, rising to a point at `yTop`, UV-mapped onto conifer boughs. */
function whorl(b: Builder, rand: () => number, yRim: number, yTop: number, radius: number, sides: number, twist: number, jag: number, rimShade: number, topShade: number, up: number, closed = false): void {
  const rim: V3[] = [];
  for (let i = 0; i < sides; i++) {
    const a = ((i + (rand() - 0.5) * 0.35) / sides) * TAU + twist;
    const rr = radius * (1 - jag + 2 * jag * rand());
    rim.push([Math.cos(a) * rr, yRim - 0.012 * rand(), Math.sin(a) * rr]);
  }
  const apex: V3 = [0, yTop, 0];
  const { u0, v0, u1, v1 } = ATLAS_UV.conifer;
  const uMid = (u0 + u1) * 0.5;
  for (let i = 0; i < sides; i++) {
    const p = rim[i]!;
    const q = rim[(i + 1) % sides]!;
    // Normals lean up as well as out: the branches hold their needles on top, so the sky lights them.
    const n1: V3 = [p[0], up * radius + 0.001, p[2]];
    const n2: V3 = [q[0], up * radius + 0.001, q[2]];
    b.vert(p, n1, rimShade, 1, undefined, [u0 + 0.06, v1 - 0.06]);
    b.vert(apex, [0, 1, 0], topShade, 1, undefined, [uMid, v0 + 0.04]);
    b.vert(q, n2, rimShade, 1, undefined, [u1 - 0.06, v1 - 0.06]);
  }
  // The far trees are drawn from outside only: without an underside, one that lies with its foot towards the eye is a hollow shell with the ground showing through.
  if (closed) for (let i = 1; i + 1 < sides; i++) for (const p of [rim[0]!, rim[i]!, rim[i + 1]!]) b.vert(p, [0, -0.4, 0], rimShade * 0.6, 1, undefined, [uMid, v1 - 0.06]);
}

/** A flattened lump of foliage UV-mapped onto a botanical atlas quadrant (birch leaves or conifer tufts). */
function lump(
  b: Builder,
  rand: () => number,
  c: V3,
  rx: number,
  ry: number,
  sides: number,
  topShade: number,
  rimShade: number,
  botShade: number,
  quad: 'birch' | 'conifer' = 'birch',
): void {
  const rimY = c[1];
  const rim: V3[] = [];
  for (let i = 0; i < sides; i++) {
    const a = ((i + (rand() - 0.5) * 0.4) / sides) * TAU;
    const rr = rx * (0.82 + 0.36 * rand());
    rim.push([c[0] + Math.cos(a) * rr, rimY + (rand() - 0.5) * ry * 0.25, c[2] + Math.sin(a) * rr]);
  }
  const top: V3 = [c[0], c[1] + ry, c[2]];
  const bot: V3 = [c[0], c[1] - ry * 0.7, c[2]];
  const nrm = (p: V3): V3 => [(p[0] - c[0]) / rx, (p[1] - c[1]) / ry * 0.9 + 0.25, (p[2] - c[2]) / rx];
  const { u0, v0, u1, v1 } = ATLAS_UV[quad];
  const uMid = (u0 + u1) * 0.5;
  for (let i = 0; i < sides; i++) {
    const p = rim[i]!;
    const q = rim[(i + 1) % sides]!;
    const uvRimL: V2 = [u0 + 0.05, v0 + 0.08];
    const uvRimR: V2 = [u1 - 0.05, v0 + 0.08];
    const uvApex: V2 = [uMid, v1 - 0.05];
    const uvBot: V2 = [uMid, v0 + 0.05];
    b.vert(p, nrm(p), rimShade, 1, undefined, uvRimL);
    b.vert(top, [0, 1, 0], topShade, 1, undefined, uvApex);
    b.vert(q, nrm(q), rimShade, 1, undefined, uvRimR);
    b.vert(q, nrm(q), rimShade * 0.8, 1, undefined, uvRimR);
    b.vert(bot, [0, -0.4, 0], botShade, 1, undefined, uvBot);
    b.vert(p, nrm(p), rimShade * 0.8, 1, undefined, uvRimL);
  }
}

function spruce(level: TreeLevel, rich: boolean): BufferGeometry {
  const b = new Builder();
  const rand = rng(11);
  const near = level === 0;
  const whorls = near ? (rich ? 10 : 8) : 4;
  const sides = near ? (rich ? 8 : 7) : 5;
  if (near) stem(b, [0, 0, 0], [0.015, 0.52, -0.01], 0.032, 0.012, 3, [0.30, 0.22, 0.17]);
  for (let k = 0; k < whorls; k++) {
    const t = k / (whorls - 1); // 0 lowest, 1 top
    const yRim = 0.08 + 0.74 * t * (near ? 1 : 0.95);
    const yTop = Math.min(1, yRim + (near ? 0.24 : 0.4) * (1 - 0.35 * t));
    const radius = 0.52 * Math.pow(1 - t, 0.86) * (near ? 1 : 0.95) + 0.025;
    whorl(b, rand, yRim, yTop, radius, sides, k * 0.95, near ? (rich ? 0.30 : 0.24) : 0.12, 0.64 + 0.18 * t, 0.94 + 0.06 * t, 0.72, !near);
  }
  // The leader: a narrow top crown spike.
  if (near) whorl(b, rand, 0.88, 1, 0.055, 4, 0.3, 0.12, 0.76, 1, 0.82);
  return b.geometry();
}

function larch(level: TreeLevel, rich: boolean): BufferGeometry {
  const b = new Builder();
  const rand = rng(23);
  const near = level === 0;
  const whorls = near ? (rich ? 8 : 6) : 3;
  const sides = near ? (rich ? 8 : 7) : 5;
  if (near) stem(b, [0, 0, 0], [-0.015, 0.56, 0.015], 0.03, 0.012, 3, [0.38, 0.28, 0.22]);
  for (let k = 0; k < whorls; k++) {
    const t = k / (whorls - 1);
    const yRim = 0.10 + 0.72 * t;
    const yTop = Math.min(1, yRim + (near ? 0.28 : 0.45));
    const radius = 0.50 * Math.pow(1 - t, 0.72) + 0.035;
    whorl(b, rand, yRim, yTop, radius, sides, k * 1.15, near ? (rich ? 0.36 : 0.30) : 0.16, 0.66 + 0.16 * t, 0.94 + 0.06 * t, 0.58, !near);
  }
  return b.geometry();
}

function pine(level: TreeLevel, rich: boolean): BufferGeometry {
  const b = new Builder();
  const rand = rng(37);
  const near = level === 0;
  const bark: V3 = [0.5, 0.33, 0.22];
  if (near) {
    stem(b, [0, 0, 0], [0.02, 0.55, 0.01], 0.034, 0.018, 5, bark);
    stem(b, [0.02, 0.45, 0.01], [0.15, 0.62, -0.06], 0.012, 0.006, 3, bark);
    stem(b, [0.02, 0.52, 0.01], [-0.14, 0.72, 0.08], 0.012, 0.006, 3, bark);
  } else {
    stem(b, [0, 0, 0], [0, 0.6, 0], 0.03, 0.02, 3, bark);
  }
  const tufts: Array<[number, number, number, number, number]> = near
    ? [[0.02, 0.4, 0.02, 0.46, 0.14], [0.15, 0.58, -0.06, 0.34, 0.11], [-0.14, 0.7, 0.08, 0.3, 0.1], [0.0, 0.88, 0.0, 0.22, 0.1]]
    : [[0, 0.58, 0, 0.46, 0.22], [0, 0.88, 0, 0.24, 0.12]];
  // The rich pine has two more tufts on lower side branches.
  if (near && rich) {
    stem(b, [0.01, 0.3, 0], [-0.2, 0.42, -0.1], 0.01, 0.005, 3, bark);
    tufts.push([-0.2, 0.42, -0.1, 0.26, 0.09], [0.1, 0.78, -0.12, 0.24, 0.08]);
  }
  for (const [x, y, z, rx, ry] of tufts) lump(b, rand, [x, y, z], rx, ry, near ? (rich ? 7 : 6) : 5, 1, 0.58, 0.32, 'conifer');
  return b.geometry();
}

function birch(level: TreeLevel, rich: boolean): BufferGeometry {
  const b = new Builder();
  const rand = rng(53);
  const near = level === 0;
  const bark: V3 = [0.86, 0.83, 0.76];
  if (near) {
    // A forked, slightly crooked pale trunk.
    stem(b, [0, 0, 0], [0.02, 0.32, 0], 0.035, 0.026, 5, bark);
    stem(b, [0.02, 0.3, 0], [-0.14, 0.62, 0.05], 0.026, 0.014, 4, bark);
    stem(b, [0.02, 0.3, 0], [0.16, 0.58, -0.05], 0.024, 0.012, 4, bark);
    stem(b, [0.0, 0.05, 0.0], [0.05, 0.5, 0.12], 0.02, 0.01, 3, bark);
  } else {
    // Far: one plain pale trunk, so the crown does not float.
    stem(b, [0, 0, 0], [0, 0.5, 0], 0.045, 0.03, 3, bark);
  }
  const lumps: Array<[number, number, number, number, number]> = near
    ? [[-0.15, 0.62, 0.04, 0.3, 0.2], [0.17, 0.6, -0.05, 0.3, 0.19], [0.0, 0.75, 0.0, 0.32, 0.22], [0.05, 0.5, 0.15, 0.24, 0.15], [-0.04, 0.88, -0.03, 0.2, 0.12]]
    : [[0, 0.58, 0, 0.5, 0.28], [0.02, 0.84, 0, 0.3, 0.16]];
  // The rich birch has three more lumps round the edge of the crown, so its outline is knobbly instead of a heap of five.
  if (near && rich) lumps.push([-0.3, 0.5, -0.1, 0.2, 0.13], [0.3, 0.46, 0.08, 0.2, 0.12], [-0.08, 0.42, -0.22, 0.18, 0.12]);
  for (const [x, y, z, rx, ry] of lumps) lump(b, rand, [x, y, z], rx, ry, near ? (rich ? 7 : 6) : 5, 1, 0.62, 0.36, 'birch');
  return b.geometry();
}

function temperateBroadleaf(level: TreeLevel, rich: boolean): BufferGeometry {
  const b = new Builder();
  const rand = rng(79);
  const near = level === 0;
  const bark: V3 = [0.34, 0.27, 0.2];
  if (near) {
    stem(b, [0, 0, 0], [0.01, 0.42, 0], 0.055, 0.036, 5, bark);
    stem(b, [0.01, 0.38, 0], [-0.14, 0.64, 0.06], 0.03, 0.014, 4, bark);
    stem(b, [0.01, 0.38, 0], [0.15, 0.62, -0.05], 0.03, 0.014, 4, bark);
  } else {
    stem(b, [0, 0, 0], [0, 0.48, 0], 0.055, 0.035, 3, bark);
  }
  const lumps: Array<[number, number, number, number, number]> = near
    ? [[-0.18, 0.64, 0.06, 0.34, 0.24], [0.18, 0.62, -0.06, 0.34, 0.23], [0.0, 0.78, 0.0, 0.38, 0.25], [0.04, 0.56, 0.18, 0.28, 0.19], [-0.04, 0.58, -0.18, 0.28, 0.18]]
    : [[0, 0.64, 0, 0.52, 0.32], [0.02, 0.86, 0, 0.32, 0.18]];
  if (near && rich) lumps.push([-0.3, 0.54, -0.08, 0.22, 0.15], [0.3, 0.52, 0.08, 0.22, 0.15]);
  for (const [x, y, z, rx, ry] of lumps) lump(b, rand, [x, y, z], rx, ry, near ? (rich ? 7 : 6) : 5, 1, 0.64, 0.34, 'birch');
  return b.geometry();
}

function aridCypress(level: TreeLevel, rich: boolean): BufferGeometry {
  const b = new Builder();
  const rand = rng(97);
  const near = level === 0;
  const bark: V3 = [0.38, 0.31, 0.24];
  stem(b, [0, 0, 0], [0, 0.88, 0], 0.035, 0.012, near ? 5 : 3, bark);
  const tiers: Array<[number, number, number]> = near
    ? [[0.24, 0.16, 0.14], [0.44, 0.19, 0.16], [0.64, 0.16, 0.15], [0.82, 0.11, 0.14], [0.94, 0.06, 0.08]]
    : [[0.38, 0.2, 0.24], [0.76, 0.14, 0.24]];
  if (near && rich) tiers.push([0.54, 0.18, 0.12]);
  for (const [y, rx, ry] of tiers) lump(b, rand, [0, y, 0], rx, ry, near ? 6 : 5, 1, 0.56, 0.28, 'conifer');
  return b.geometry();
}

function aridScrub(level: TreeLevel, rich: boolean): BufferGeometry {
  const b = new Builder();
  const rand = rng(113);
  const near = level === 0;
  const bark: V3 = [0.46, 0.39, 0.3];
  if (near) {
    stem(b, [0, 0, 0], [-0.12, 0.36, 0.04], 0.03, 0.014, 4, bark);
    stem(b, [0, 0, 0], [0.14, 0.34, -0.05], 0.03, 0.014, 4, bark);
  } else {
    stem(b, [0, 0, 0], [0, 0.34, 0], 0.04, 0.022, 3, bark);
  }
  const tufts: Array<[number, number, number, number, number]> = near
    ? [[-0.14, 0.42, 0.05, 0.36, 0.13], [0.16, 0.4, -0.06, 0.34, 0.12], [0.0, 0.52, 0.0, 0.44, 0.14]]
    : [[0, 0.44, 0, 0.52, 0.18]];
  if (near && rich) tufts.push([0.04, 0.36, 0.18, 0.26, 0.1], [-0.06, 0.38, -0.18, 0.26, 0.1]);
  for (const [x, y, z, rx, ry] of tufts) lump(b, rand, [x, y, z], rx, ry, near ? 6 : 5, 1, 0.66, 0.36, 'birch');
  return b.geometry();
}

function aridPalm(level: TreeLevel, rich: boolean): BufferGeometry {
  const b = new Builder();
  const rand = rng(131);
  const near = level === 0;
  const bark: V3 = [0.5, 0.42, 0.32];
  stem(b, [0, 0, 0], [0.06, 0.45, 0.02], 0.042, 0.032, near ? 5 : 3, bark);
  stem(b, [0.06, 0.45, 0.02], [0.03, 0.82, -0.01], 0.032, 0.024, near ? 5 : 3, bark);
  const fronds: Array<[number, number, number, number, number]> = near
    ? [[0.03, 0.86, -0.01, 0.48, 0.12], [0.16, 0.8, 0.1, 0.3, 0.09], [-0.14, 0.8, -0.1, 0.3, 0.09]]
    : [[0.03, 0.84, -0.01, 0.48, 0.15]];
  if (near && rich) fronds.push([-0.12, 0.82, 0.12, 0.28, 0.08], [0.14, 0.82, -0.12, 0.28, 0.08]);
  for (const [x, y, z, rx, ry] of fronds) lump(b, rand, [x, y, z], rx, ry, near ? 6 : 5, 1, 0.68, 0.34, 'conifer');
  return b.geometry();
}

/** One thin twig: a long, narrow triangle. The near tree material draws both sides by itself, the far one needs them doubled. */
function twig(b: Builder, rand: () => number, from: V3, angle: number, out: number, up: number, width: number, bark: V3, bothSides: boolean): V3 {
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  const tip: V3 = [from[0] + c * out, Math.min(1, from[1] + up), from[2] + s * out];
  // Half the twigs are turned edge-on to the others, so a crown is as full from every side.
  const side: V3 = rand() < 0.5 ? [s * width, 0, -c * width] : [0, width, 0];
  const n: V3 = [c * 0.6, 0.8, s * 0.6];
  const p: V3 = [from[0] + side[0], from[1] + side[1], from[2] + side[2]];
  const q: V3 = [from[0] - side[0], Math.max(0, from[1] - side[1]), from[2] - side[2]];
  for (const v of bothSides ? [p, q, tip, q, p, tip] : [p, q, tip]) b.vert(v, n, 0.8, 0, bark, BARK_UV);
  return tip;
}

/** A tree that has dropped its leaves: trunk, boughs and a haze of thin twigs. `wide` = half the crown, `forks` = where the boughs leave the trunk. */
function bareTree(level: TreeLevel, rich: boolean, seed: number, wide: number, forks: [number, number], rise: number, trunk: V3, twigs: V3): BufferGeometry {
  const b = new Builder();
  const rand = rng(seed);
  const near = level === 0;
  stem(b, [0, 0, 0], [0.02, near ? forks[1] : 0.6, 0], near ? 0.032 : 0.04, 0.012, near ? 4 : 3, trunk);
  const boughs = near ? (rich ? 13 : 9) : 7;
  for (let i = 0; i < boughs; i++) {
    const t = i / (boughs - 1);
    const y = forks[0] + (forks[1] - forks[0]) * t;
    const a = i * 2.4 + rand() * 0.6;
    const out = wide * (1 - 0.65 * t) * (0.7 + 0.3 * rand());
    const up = rise * (0.6 + 0.4 * rand()) * (1.05 - y);
    const from: V3 = [0.02 * t, y, 0];
    twig(b, rand, from, a, out, up, near ? 0.011 : 0.03, near ? trunk : twigs, !near);
    // The twigs of this bough, thicker in the far model, which has to read as a grey-brown haze from kilometres away.
    const n = near ? (rich ? 7 : 5) : 2;
    for (let k = 0; k < n; k++) {
      const u = 0.35 + 0.6 * rand();
      const at: V3 = [from[0] + Math.cos(a) * out * u, y + up * u, Math.sin(a) * out * u];
      twig(b, rand, at, a + (rand() - 0.5) * 2.6, wide * (0.25 + 0.3 * rand()), rise * 0.3 * (0.4 + rand()), near ? 0.006 : 0.024, twigs, !near);
    }
  }
  // The leader reaches the top.
  twig(b, rand, [0.02, forks[1] - 0.05, 0], 1.3, 0.03, 1.05 - forks[1], near ? 0.012 : 0.03, twigs, !near);
  return b.geometry();
}

const bareBirch = (level: TreeLevel, rich: boolean): BufferGeometry => bareTree(level, rich, 53, 0.42, [0.2, 0.75], 0.75, [0.62, 0.59, 0.54], [0.17, 0.115, 0.095]);
const bareLarch = (level: TreeLevel, rich: boolean): BufferGeometry => bareTree(level, rich, 23, 0.46, [0.12, 0.88], 0.22, [0.2, 0.15, 0.12], [0.24, 0.17, 0.10]);
const bareBroadleaf = (level: TreeLevel, rich: boolean): BufferGeometry => bareTree(level, rich, 79, 0.48, [0.28, 0.75], 0.7, [0.2, 0.165, 0.13], [0.13, 0.10, 0.08]);

/** The tint range of each species' foliage, calibrated to sub-arctic Iceland tones. */
export const FOLIAGE_TINT: Record<Species, readonly [string, string]> = {
  0: ['#1d3b22', '#2f532d'],
  1: ['#28411f', '#3f5b2b'],
  2: ['#3c5323', '#5f722d'],
  3: ['#334e21', '#546b2b'],
};

export const SUBARCTIC_TREE_THEME: TreeBiomeTheme = {
  id: 'subarctic',
  label: 'Sub-Arctic / North Atlantic',
  tints: FOLIAGE_TINT,
  builders: { 0: spruce, 1: pine, 2: larch, 3: birch },
  baked: { 0: 'spruce', 1: 'pine', 2: 'larch', 3: 'birch' },
};

export const TEMPERATE_TREE_THEME: TreeBiomeTheme = {
  id: 'temperate',
  label: 'Temperate European Forest',
  tints: {
    0: ['#1e4220', '#315e2c'],
    1: ['#2b4a21', '#45692e'],
    2: ['#2d5622', '#4f7a31'],
    3: ['#366126', '#5c8536'],
  },
  builders: { 0: spruce, 1: pine, 2: temperateBroadleaf, 3: temperateBroadleaf },
  baked: { 0: 'spruce', 1: 'pine', 2: 'broadleaf', 3: 'broadleaf' },
};

export const ARID_TREE_THEME: TreeBiomeTheme = {
  id: 'arid',
  label: 'Arid / Mediterranean Scrub & Palm',
  tints: {
    0: ['#2e4629', '#455c37'],
    1: ['#3d512d', '#5a6b3d'],
    2: ['#565f37', '#7b7c49'],
    3: ['#4a5e32', '#6e7b44'],
  },
  builders: { 0: aridCypress, 1: pine, 2: aridScrub, 3: aridPalm },
};

/** The same woods in winter: spruce and pine stay green, birch, larch and other leaf trees are bare. */
export const SUBARCTIC_WINTER_THEME: TreeBiomeTheme = { ...SUBARCTIC_TREE_THEME, id: 'subarctic-winter', label: 'Sub-Arctic, winter', bare: [2, 3], builders: { 0: spruce, 1: pine, 2: bareLarch, 3: bareBirch }, baked: { 0: 'spruce', 1: 'pine', 2: 'bare-larch', 3: 'bare-birch' } };
export const TEMPERATE_WINTER_THEME: TreeBiomeTheme = { ...TEMPERATE_TREE_THEME, id: 'temperate-winter', label: 'Temperate forest, winter', bare: [2, 3], builders: { 0: spruce, 1: pine, 2: bareBroadleaf, 3: bareBirch }, baked: { 0: 'spruce', 1: 'pine', 2: 'bare-broadleaf', 3: 'bare-birch' } };

/** The winter version of a theme when there is one and snow lies on low ground, otherwise the theme itself. */
export function seasonalTreeTheme(id: string | undefined, snowlineM: number): string {
  const base = id ?? SUBARCTIC_TREE_THEME.id;
  return snowlineM < 450 && TREE_THEMES.has(`${base}-winter`) ? `${base}-winter` : base;
}

const TREE_THEMES = new Map<string, TreeBiomeTheme>([
  [SUBARCTIC_TREE_THEME.id, SUBARCTIC_TREE_THEME],
  [TEMPERATE_TREE_THEME.id, TEMPERATE_TREE_THEME],
  [ARID_TREE_THEME.id, ARID_TREE_THEME],
  [SUBARCTIC_WINTER_THEME.id, SUBARCTIC_WINTER_THEME],
  [TEMPERATE_WINTER_THEME.id, TEMPERATE_WINTER_THEME],
]);

/** Register a custom theater tree theme (replaces models in-place across the 4 fixed species slots). */
export function registerTreeTheme(theme: TreeBiomeTheme): void {
  TREE_THEMES.set(theme.id, theme);
}

/** Look up a registered theater tree theme by id (falls back to sub-arctic Iceland). */
export function treeThemeById(id?: string | null): TreeBiomeTheme {
  return (id ? TREE_THEMES.get(id) : undefined) ?? SUBARCTIC_TREE_THEME;
}

const cache = new Map<string, BufferGeometry>();

/** The geometry for a species slot at a level (0 near and detailed, 1 far and plain) for a theater tree theme. Built once and shared. */
export function treeGeometry(species: Species, level: TreeLevel, rich = false, themeId = 'subarctic'): BufferGeometry {
  const theme = treeThemeById(themeId);
  const grown = level === 0 && theme.baked ? bakedTree(theme.baked[species], 'near') : null;
  if (grown) return grown;
  const r = rich && level === 0;
  const key = `${theme.id}:${species}:${level}:${r ? 'rich' : 'std'}`;
  let g = cache.get(key);
  if (!g) {
    g = theme.builders[species](level, r);
    cache.set(key, g);
  }
  return g;
}
