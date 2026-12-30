// Grows the close tree models with EZ-Tree and packs them for the game (ADR-105).
//   git clone https://github.com/dgreenheck/ez-tree /tmp/ez-tree      (built with commit dcf309b, version 1.1.0)
//   node tools/flora/bake_trees.mjs /tmp/ez-tree                      writes content/flora/trees.bin and trees.json
// EZ-Tree grows the skeleton (where each bough and each spray of leaves sits). The meshes are made here, because the game wants things its
// own mesher does not do: one tree 1 tall with a crown 1 wide, light and shade baked into the vertex colours, one picture for leaves and bark,
// and three levels that share a skeleton, so that a tree keeps its shape as it comes nearer.
import { build } from 'esbuild';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const ez = resolve(process.argv[2] ?? '/tmp/ez-tree');
const bundle = join(tmpdir(), `ez-tree-${process.pid}.mjs`);
await build({ entryPoints: [join(ez, 'src/lib/index.js')], bundle: true, format: 'esm', platform: 'node', outfile: bundle, nodePaths: [join(root, 'node_modules')], logLevel: 'error' });
const { Tree } = await import(pathToFileURL(bundle).href);

const LEAF_CELL = { needles: 0, birch: 1, oak: 2 };
const BARK_CELL = { birch: 0, pine: 1, spruce: 2, oak: 3 };
/** Where the stem stands in each leaf picture, across its width. */
const STEM_X = { needles: 0.44, birch: 0.46, oak: 0.48 };

// `bough` darkens the wood by its order (trunk, boughs, twigs): only a birch's trunk is white.
// `aspect` is height over crown width as the game plants the tree (world/trees.ts). Lengths are in the generator's own unit; only ratios matter.
// `close`, `mid` and `near` say how each level is drawn: every nth spray, its size, crossed squares or not, and which boughs keep their wood.
const KINDS = {
  spruce: {
    leaf: 'needles', bark: 'spruce', aspect: 2.5, seeds: [11, 47],
    opt: { type: 'evergreen', levels: 1, length: [50, 11.3], radius: [0.75, 0.32], angle: [0, 106], children: [84], start: [0, 0.05], gnarl: [0.01, 0.05], sections: [10, 4], force: 0.012, leaves: { count: 9, start: 0.12, size: 4.6, angle: 48 } },
  },
  pine: {
    leaf: 'needles', bark: 'pine', aspect: 1.85, seeds: [5, 23],
    opt: { type: 'evergreen', levels: 2, length: [46, 26, 7], radius: [1.0, 0.42, 0.5], angle: [0, 72, 50], children: [24, 4], start: [0, 0.36, 0.45], gnarl: [0.03, 0.09, 0.06], sections: [10, 6, 3], force: 0.02, leaves: { count: 7, start: 0.35, size: 5.4, angle: 45 } },
  },
  larch: {
    leaf: 'needles', bark: 'spruce', aspect: 3.2, seeds: [31, 8],
    opt: { type: 'evergreen', levels: 1, length: [50, 9], radius: [0.7, 0.3], angle: [0, 92], children: [64], start: [0, 0.1], gnarl: [0.015, 0.07], sections: [10, 4], force: 0.015, leaves: { count: 8, start: 0.15, size: 3.7, angle: 55 } },
  },
  birch: {
    leaf: 'birch', bark: 'birch', bough: [1, 0.5, 0.3], aspect: 1.12, seeds: [36330, 71], stems: 3,
    opt: { type: 'deciduous', levels: 2, length: [15, 9, 6], radius: [0.42, 0.55, 0.55], angle: [0, 52, 48], children: [7, 4], start: [0, 0.25, 0.2], gnarl: [0.05, 0.09, 0.12], sections: [8, 5, 4], force: 0.012, leaves: { count: 7, start: 0.15, size: 3.4, angle: 45 } },
  },
  broadleaf: {
    leaf: 'oak', bark: 'oak', aspect: 1.5, seeds: [4, 90],
    opt: { type: 'deciduous', levels: 2, length: [22, 15, 8], radius: [1.1, 0.55, 0.55], angle: [0, 56, 50], children: [9, 5], start: [0, 0.3, 0.2], gnarl: [0.05, 0.09, 0.1], sections: [8, 5, 4], force: 0.01, leaves: { count: 8, start: 0.15, size: 4.6, angle: 45 } },
  },
  'bare-birch': {
    leaf: null, bark: 'birch', twig: [0.17, 0.115, 0.095], least: [0.0042, 0.0026], aspect: 1.12, seeds: [36330, 71], stems: 3,
    opt: { type: 'deciduous', levels: 3, length: [15, 9, 6, 3.2], radius: [0.42, 0.55, 0.5, 0.5], angle: [0, 48, 45, 42], children: [7, 5, 4], start: [0, 0.25, 0.2, 0.15], gnarl: [0.05, 0.09, 0.12, 0.1], sections: [8, 5, 3, 2], force: 0.012, leaves: { count: 1, start: 0.9, size: 1, angle: 45 } },
  },
  'bare-larch': {
    // `least`: how thin its boughs and twigs may get, as a share of the crown. A larch has thin boughs, and thinner than this it is a bare pole.
    leaf: null, bark: 'spruce', twig: [0.24, 0.17, 0.10], least: [0.0062, 0.0042], aspect: 3.2, seeds: [31, 8],
    opt: { type: 'evergreen', levels: 2, length: [50, 10.5, 3.6], radius: [0.7, 0.3, 0.6], angle: [0, 92, 50], children: [64, 6], start: [0, 0.1, 0.15], gnarl: [0.015, 0.07, 0.05], sections: [10, 4, 2], force: 0.015, leaves: { count: 1, start: 0.9, size: 1, angle: 45 } },
  },
  'bare-broadleaf': {
    leaf: null, bark: 'oak', twig: [0.13, 0.10, 0.08], aspect: 1.5, seeds: [4, 90],
    opt: { type: 'deciduous', levels: 3, length: [22, 15, 8, 4], radius: [1.1, 0.55, 0.5, 0.5], angle: [0, 52, 46, 42], children: [8, 5, 4], start: [0, 0.3, 0.2, 0.15], gnarl: [0.05, 0.09, 0.1, 0.1], sections: [8, 5, 3, 2], force: 0.01, leaves: { count: 1, start: 0.9, size: 1, angle: 45 } },
  },
};
const LEVELS = [
  { name: 'close', leaf: { every: 1, scale: 1, cross: true }, wood: { depth: 9, sides: [7, 4, 3, 3], rings: [99, 3, 1, 1] } },
  { name: 'mid', leaf: { every: 3, scale: 1.55, cross: false }, wood: { depth: 1, sides: [4, 1, 1, 1], rings: [4, 1, 1, 1] } },
  { name: 'near', leaf: { every: 11, scale: 2.5, cross: false }, wood: { depth: 0, sides: [3, 1, 1, 1], rings: [2, 1, 1, 1] } },
];

const by = (list) => Object.fromEntries(list.map((v, i) => [i, v]));
function grow(kind, seed) {
  const o = kind.opt;
  const t = new Tree();
  t.options.copy({
    seed, type: o.type,
    branch: {
      levels: o.levels, angle: by(o.angle), children: by(o.children), force: { direction: { x: 0, y: 1, z: 0 }, strength: o.force }, gnarliness: by(o.gnarl),
      length: by(o.length), radius: by(o.radius), sections: by(o.sections), segments: by([8, 6, 4, 3]), start: by(o.start), taper: by([0.7, 0.7, 0.7, 0.7]), twist: by([0, 0, 0, 0]),
    },
    leaves: { ...o.leaves, billboard: 'double', sizeVariance: 0.25 },
  });
  t.createGeometry(); // grows t.skeleton
  return t.skeleton;
}

/** Turns every bough and spray of a skeleton to lean (for a birch of several stems). */
function lean(sk, x, z, THREEq) {
  const turn = (v) => v.applyQuaternion(THREEq);
  for (const b of sk.branches) for (const s of b.sections) { turn(s.origin); s.origin.x += x; s.origin.z += z; s.orientation.setFromQuaternion(new THREEq.constructor().setFromEuler(s.orientation).premultiply(THREEq)); }
  for (const l of sk.leaves) { turn(l.origin); l.origin.x += x; l.origin.z += z; l.orientation.setFromQuaternion(new THREEq.constructor().setFromEuler(l.orientation).premultiply(THREEq)); }
  return sk;
}

const { Vector3, Quaternion } = await import(pathToFileURL(join(root, 'node_modules/three/build/three.module.js')).href);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

function skeletonOf(kind, seed) {
  if (!kind.stems) return grow(kind, seed);
  const all = { branches: [], leaves: [] };
  for (let i = 0; i < kind.stems; i++) {
    const a = i * 2.3 + seed;
    const tilt = 0.12 + 0.1 * i;
    const sk = lean(grow(kind, seed + i * 101), Math.cos(a) * 0.5, Math.sin(a) * 0.5, new Quaternion().setFromAxisAngle(new Vector3(Math.sin(a), 0, -Math.cos(a)), tilt * -1));
    all.branches.push(...sk.branches);
    all.leaves.push(...sk.leaves);
  }
  return all;
}

/** Which level of bough a branch is: EZ-Tree does not say, so read it off the thickness order it grows in (trunk first, then its boughs). */
function depths(sk, kind) {
  const n = kind.opt.children;
  const evergreen = kind.opt.type === 'evergreen';
  const stems = kind.stems ?? 1;
  const per = sk.branches.length / stems;
  const out = new Array(sk.branches.length);
  // Breadth first: every branch of a level is grown before the next. A leaf tree's branch also carries on as one branch of the next level.
  const counts = [1];
  for (let l = 0; l < kind.opt.levels; l++) counts.push(counts[l] * (n[l] + (evergreen ? 0 : 1)));
  const starts = counts.map((_, l) => counts.slice(0, l).reduce((a, b) => a + b, 0));
  for (let i = 0; i < out.length; i++) { const k = i % per; let l = 0; while (l + 1 < starts.length && k >= starts[l + 1]) l++; out[i] = l; }
  if (counts.reduce((a, b) => a + b, 0) !== per) throw new Error(`unexpected number of boughs: ${per} against ${counts}`);
  return out;
}

const taper = (kind, up) => (kind.opt.type === 'evergreen' ? 1.12 - 0.86 * clamp(up, 0, 1) ** 1.3 : 1);

function mesh(kind, sk, depth, frame, level) {
  const pos = [], nrm = [], col = [], uv = [], idx = [];
  const { top, crown, radiusAt } = frame;
  const vert = (p, n, c, leaf, u, v) => {
    pos.push(p.x / crown, p.y / top, p.z / crown);
    const m = new Vector3(n.x * crown, n.y * top, n.z * crown).normalize(); // so that the game's stretching of the tree gives back this direction
    nrm.push(m.x, m.y, m.z);
    col.push(c[0], c[1], c[2], leaf);
    uv.push(u, v);
    return pos.length / 3 - 1;
  };
  /** How open to the sky a point is: dark deep in the crown and low down, light at the tips. */
  const open = (p) => {
    const out = Math.hypot(p.x, p.z) / Math.max(0.05 * crown, radiusAt(p.y));
    return clamp(0.4 + 0.45 * Math.min(1.15, out) + 0.2 * (p.y / top), 0.32, 1);
  };
  sk.branches.forEach((b, i) => {
    const d = depth[i];
    if (d > level.wood.depth && kind.leaf) return;
    if (!kind.leaf && level.name === 'near' && (d > 2 || (d === 2 && i % 2))) return;
    const bare = !kind.leaf;
    const sides = level.wood.sides[d];
    const want = level.wood.rings[d];
    const n = b.sections.length - 1;
    const steps = Math.min(n, want);
    const cell = BARK_CELL[kind.bark];
    const twig = kind.twig && d >= 2;
    const thick = level.name === 'close' ? 1 : level.name === 'mid' ? 1.25 : 2.2;
    if (sides === 1) {
      // One flat sliver, every other one turned on its side. Both faces of a close tree are drawn.
      const [s, e] = [b.sections[0], b.sections[n]];
      const way = e.origin.clone().sub(s.origin).normalize();
      const across = (i % 2 ? new Vector3(0, 1, 0) : new Vector3(way.z, 0, -way.x)).addScaledVector(way, i % 2 ? -way.y : 0).normalize();
      const w = Math.max(s.radius, crown * (kind.least?.[d >= 2 ? 1 : 0] ?? 0.002)) * thick * 1.2;
      const o = open(s.origin) * (bare ? 1 : 0.8) * (kind.bough?.[Math.min(d, 2)] ?? 1);
      const c = twig ? kind.twig : [o, o, o];
      const n3 = new Vector3(way.x * 0.6, 0.8, way.z * 0.6);
      const at = [[-1, s.origin, 0.04], [1, s.origin, 0.04], [0, e.origin, 0.96]];
      idx.push(...at.map(([q, p, v]) => vert(p.clone().addScaledVector(across, q * w), n3, c, 0, twig ? -1 : (cell + 0.5 + 0.3 * q) / 4, twig ? -1 : 0.5 * v)));
      return;
    }
    const rows = [];
    for (let k = 0; k <= steps; k++) {
      const s = b.sections[Math.round((k / steps) * n)];
      // A twig thinner than a pixel flickers: keep it at least as thick as this share of the tree.
      const r = Math.max(s.radius * (d === 0 ? 1 : thick), k === steps ? 0 : crown * (kind.least?.[twig ? 1 : 0] ?? (twig ? 0.0016 : 0.0022)) * thick);
      const row = [];
      const isTip = k === steps && (d > 0 || kind.leaf);
      for (let j = 0; j < (isTip ? 1 : sides); j++) {
        const a = (j / sides) * Math.PI * 2;
        const dir = new Vector3(Math.cos(a), 0, Math.sin(a)).applyEuler(s.orientation);
        const p = s.origin.clone().addScaledVector(dir, isTip ? 0 : r);
        if (k === 0 && d === 0) p.y = -0.07 * top; // into the ground, so that a trunk on a slope has no edge in the air
        // Up and round in mirrored strips, so that the bark needs no repeating picture.
        const round = 1 - Math.abs(1 - (2 * j) / sides);
        const along = (k % 2 ? 0.96 : 0.04);
        const o = open(p) * (bare ? 1.05 : d === 0 ? 0.9 : 0.8) * (kind.bough?.[Math.min(d, 2)] ?? 1);
        // 0 = bark from the picture, and a twig is one plain spot of it, coloured here
        const c = twig ? kind.twig : [Math.min(1, o), Math.min(1, o), Math.min(1, o)];
        row.push(vert(p, dir, c, 0, twig ? -1 : (cell + 0.05 + 0.9 * round) / 4, twig ? -1 : 0.5 * along)); // -1: no picture, the plain colour
      }
      rows.push(row);
    }
    for (let k = 0; k < steps; k++) {
      const [r0, r1] = [rows[k], rows[k + 1]];
      for (let j = 0; j < sides; j++) {
        const j2 = (j + 1) % sides;
        if (r1.length === 1) idx.push(r0[j], r1[0], r0[j2]);
        else idx.push(r0[j], r1[j], r1[j2], r0[j], r1[j2], r0[j2]);
      }
    }
  });
  if (kind.leaf) {
    const cell = LEAF_CELL[kind.leaf];
    const stem = STEM_X[kind.leaf];
    // Sprays are taken in an order that has nothing to do with where they sit, so thinning them out leaves no gaps on one side.
    const order = sk.leaves.map((l, i) => [((i * 0.754877666) % 1), l]).sort((a, b) => a[0] - b[0]).map((e) => e[1]);
    const n = Math.ceil(order.length / level.leaf.every);
    for (let i = 0; i < n; i++) {
      const l = order[i];
      // An evergreen runs out in a spike: its sprays get smaller towards the top.
      // Sprays of a leaf tree differ in shade, or the crown reads as one smooth ball.
      const shade = kind.leaf === 'needles' ? 1 : 0.72 + 0.36 * ((i * 0.618034) % 1);
      const size = l.size * level.leaf.scale * taper(kind, l.origin.y / top);
      for (let q = 0; q < (level.leaf.cross ? 2 : 1); q++) {
        const turn = q * Math.PI / 2 + (level.leaf.cross ? 0 : i * 1.3);
        const corner = (x, y) => new Vector3(x * Math.cos(turn) * size * 0.86, y * size, x * Math.sin(turn) * size * 0.86).applyEuler(l.orientation).add(l.origin);
        const at = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v]) => [u, v, corner(u - stem, v)]);
        const ids = at.map(([u, v, p]) => {
          p.y = clamp(p.y, 0.01 * top, top);
          // Lit as one soft mass: the normal points out of the crown and up, with a little of the spray's own way.
          const own = p.clone().sub(l.origin).normalize();
          const n3 = new Vector3(p.x, 0, p.z).normalize().multiplyScalar(0.8).add(new Vector3(0, 0.55 + 0.5 * (p.y / top), 0)).addScaledVector(own, 0.45).normalize();
          const o = open(p) * shade;
          return vert(p, n3, [o, o, o], 1, (cell + 0.012 + 0.976 * u) / 4, 0.5 + 0.5 * (0.004 + 0.984 * v));
        });
        idx.push(ids[0], ids[1], ids[2], ids[0], ids[2], ids[3]);
      }
    }
  }
  return { pos, nrm, col, uv, idx };
}

const chunks = [];
let bytes = 0;
const push = (typed) => { const b = Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength); const at = bytes; chunks.push(b); bytes += b.length; const pad = (4 - (bytes % 4)) % 4; if (pad) { chunks.push(Buffer.alloc(pad)); bytes += pad; } return at; };
const table = {};
for (const [name, kind] of Object.entries(KINDS)) {
  table[name] = [];
  for (const seed of kind.seeds) {
    const sk = skeletonOf(kind, seed);
    const depth = depths(sk, kind);
    // The tree's own height and breadth: the outline that the leaves (or bare twigs) reach.
    const reach = [];
    for (const l of sk.leaves) reach.push(new Vector3(0, l.size * (kind.leaf ? 0.75 * taper(kind, l.origin.y / kind.opt.length[0]) : 0), 0).applyEuler(l.orientation).add(l.origin));
    for (const b of sk.branches) reach.push(b.sections[b.sections.length - 1].origin);
    const top = Math.max(...reach.map((p) => p.y));
    const rad = reach.map((p) => Math.hypot(p.x, p.z)).sort((a, b) => a - b);
    const crown = 2 * rad[Math.floor(rad.length * 0.97)];
    const bands = new Array(16).fill(0.02 * crown);
    for (const p of reach) { const b = clamp(Math.floor((p.y / top) * 16), 0, 15); bands[b] = Math.max(bands[b], Math.hypot(p.x, p.z)); }
    const radiusAt = (y) => { const f = clamp((y / top) * 16 - 0.5, 0, 15); const i = Math.floor(f); return bands[i] + (bands[Math.min(15, i + 1)] - bands[i]) * (f - i); };
    console.log(name, seed, 'height/crown', (top / crown).toFixed(2), 'wanted', kind.aspect, 'boughs', sk.branches.length, 'sprays', sk.leaves.length);
    const row = {};
    for (const level of LEVELS) {
      const m = mesh(kind, sk, depth, { top, crown, radiusAt }, level);
      const v = m.pos.length / 3;
      if (v > 65535) throw new Error('too many corners');
      // -2..2 in 16 bits for places, 8 bits for the rest
      row[level.name] = {
        v, i: m.idx.length,
        pos: push(Int16Array.from(m.pos, (x) => Math.round(clamp(x, -2, 2) * 16383))),
        uv: push(Int16Array.from(m.uv, (x) => Math.round(x * 16383))),
        nrm: push(Int8Array.from(m.nrm, (x) => Math.round(x * 127))),
        col: push(Uint8Array.from(m.col, (x) => Math.round(clamp(x, 0, 1) * 255))),
        idx: push(Uint16Array.from(m.idx)),
      };
      console.log('   ', level.name, m.idx.length / 3, 'triangles', v, 'corners');
    }
    table[name].push(row);
  }
}
mkdirSync(join(root, 'content/flora'), { recursive: true });
writeFileSync(join(root, 'content/flora/trees.bin'), Buffer.concat(chunks));
writeFileSync(join(root, 'content/flora/trees.json'), JSON.stringify(table));
console.log('trees.bin', bytes, 'bytes');
