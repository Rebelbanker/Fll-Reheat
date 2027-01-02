import { LC_CELLS, LC_CELL_M, GROUND, lcClass, lcConifer, lcCover, type LandCoverField } from './landcover';

// Where the trees go. The ground-cover map says how much of each 20 m cell is under tree canopy (0-7) and whether the trees are
// conifers or broadleaved; this turns that into individual trees, the same way every time (a hash of the cell, no random numbers), so
// a forest looks the same on every flight and a tree never moves when a batch is rebuilt.

/** Trees per 20 m cell at full canopy cover, for each density level (0 = near and dense, 1 = far and sparse but bigger crowns). */
export const TREES_PER_CELL = [4.8, 0.8];
/** Crown size multiplier per density level, so the sparse far level still covers the ground about as much. */
export const CROWN_SCALE = [1, 2.2];

/** Floats per tree in a plan. */
export const TREE_STRIDE = 7;

/** The kinds of tree. Conifers are 0-2 and broadleaved trees 3; a plan's `species` slot holds one of these. */
export const SPECIES = { spruce: 0, pine: 1, larch: 2, birch: 3 } as const;
export type Species = (typeof SPECIES)[keyof typeof SPECIES];

export interface TreePlan {
  /** Per tree: metres east of the tile's west edge, metres south of its north edge, height m, crown width m, yaw radians, tint 0..1, species (see SPECIES). */
  conifer: Float32Array;
  broad: Float32Array;
  nConifer: number;
  nBroad: number;
}

/**
 * Real forests are not an even scatter: stands thicken and thin, and a stand has clearings and glades. This is smooth noise (0..1, average about 0.5) over
 * the ground at `scaleM` metres per feature, from the same kind of hash as everything here, so the same on every flight. `gx`, `gy` are metres in the tile's
 * own frame plus the tile's own offset, so the noise carries on across tile edges.
 */
export function standNoise(gx: number, gy: number, scaleM: number, seed: number): number {
  const x = gx / scaleM;
  const y = gy / scaleM;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = hash(x0, y0, seed) * (1 - sx) + hash(x0 + 1, y0, seed) * sx;
  const b = hash(x0, y0 + 1, seed) * (1 - sx) + hash(x0 + 1, y0 + 1, seed) * sx;
  return a * (1 - sy) + b * sy;
}

/** How thick the stand is here compared with the average (0.1 in a glade to 1.7 in the thickest part), from two scales of noise. */
export function standDensity(gx: number, gy: number): number {
  const n = 0.65 * standNoise(gx, gy, 140, 7) + 0.35 * standNoise(gx, gy, 45, 19);
  return Math.min(1.7, Math.max(0.1, 0.3 + 1.4 * n));
}

/** Per species: height multiplier, crown width multiplier. A pine is shorter and broader than a spruce, a larch taller and slimmer. */
const SPECIES_SHAPE: Record<Species, readonly [number, number]> = { 0: [1, 1], 1: [0.82, 1.12], 2: [1.12, 0.88], 3: [1, 1] };

/** The species of a conifer at this cell: stands are mostly one species (80 m blocks), with some of the others mixed in. */
export function conifersAt(c: number, r: number, seed: number, k: number): Species {
  let stand = hash(c >> 2, r >> 2, seed + 211);
  if (hash(c * 13 + k, r, seed + 223) < 0.18) stand = hash(c + k * 17, r + 5, seed + 229); // a few trees of another species
  return stand < 0.52 ? SPECIES.spruce : stand < 0.78 ? SPECIES.pine : SPECIES.larch;
}

function hash(a: number, b: number, c: number): number {
  let h = Math.imul(a, 374761393) ^ Math.imul(b, 668265263) ^ Math.imul(c, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Can trees stand on this ground class? */
export function treeGround(cls: number): boolean {
  return cls !== GROUND.none && cls !== GROUND.water && cls !== GROUND.snow && cls !== GROUND.playa;
}

/**
 * Plants the trees of one square block of cells: columns c0 .. c0+n-1 and rows r0 .. r0+n-1 of a tile's ground-cover map.
 * `level` picks the density table (see TREES_PER_CELL) and `density` scales it (the scenery tier: 0.5 is half as many trees, 1.4 is 40 % more; the trees
 * a lower density plants are mostly the same ones, in the same places, as a higher density plants). `tx`, `ty` seed the hash so neighbouring tiles differ.
 */
export function plantTrees(field: LandCoverField, tx: number, ty: number, c0: number, r0: number, n: number, level: 0 | 1, density = 1, shape: readonly [number, number] = [1, 1]): TreePlan {
  const perCell = TREES_PER_CELL[level]! * density;
  const crown = CROWN_SCALE[level]!;
  // Upper bound: every cell at full cover in the thickest stand gets ceil(perCell * 1.7) trees, plus one for the random rounding.
  const cap = Math.ceil(perCell * 1.7 + 1) * n * n;
  const conifer = new Float32Array(cap * TREE_STRIDE);
  const broad = new Float32Array(cap * TREE_STRIDE);
  let nc = 0;
  let nb = 0;
  const tileM = LC_CELLS * LC_CELL_M;
  for (let r = r0; r < r0 + n && r < LC_CELLS; r++) {
    for (let c = c0; c < c0 + n && c < LC_CELLS; c++) {
      const b = field.bytes[r * LC_CELLS + c]!;
      const cover = lcCover(b);
      if (cover === 0 || !treeGround(lcClass(b))) continue;
      const isConifer = lcConifer(b);
      const seed = (ty * 64 + tx) * 7 + level;
      // Thicker in the heart of a stand, thin in glades: the same for both levels (the noise does not know the level), so a clearing stays a clearing.
      const gx = tx * tileM + (c + 0.5) * LC_CELL_M;
      const gy = ty * tileM + (r + 0.5) * LC_CELL_M;
      const dens = standDensity(gx, gy);
      const expected = (cover / 7) * perCell * dens;
      let count = Math.floor(expected);
      if (hash(c, r, seed + 1) < expected - count) count++;
      for (let k = 0; k < count; k++) {
        const u = hash(c * 8 + k, r, seed + 11);
        const v = hash(c, r * 8 + k, seed + 23);
        const s1 = hash(c + k * 131, r + 977, seed + 37);
        // Colour: mostly a stand's own shade (a whole patch of forest is a little lighter or darker, yellower or bluer than the next), a little each tree's own.
        const tint = Math.min(1, Math.max(0, 0.15 + 0.7 * standNoise(gx, gy, 260, 31) + 0.3 * (hash(c + 5003, r + k * 71, seed + 53) - 0.5)));
        const x = (c + u) * LC_CELL_M;
        const y = (r + v) * LC_CELL_M;
        const species: Species = isConifer ? conifersAt(c, r, seed, k) : SPECIES.birch;
        const [hMul, wMul] = SPECIES_SHAPE[species];
        // Sparse cover means scrub and stunted trees at the edge of a stand: smaller. Light and room in a glade give a broader crown.
        const size = (0.55 + 0.45 * (cover / 7)) * (0.75 + 0.5 * s1) * (0.88 + 0.12 * Math.min(dens, 1.3));
        // Planted conifers reach 10-15 m in the older stands; Iceland's own birch is low and many-stemmed, scrub of 2-4 m, taller only in the sheltered woods.
        const baseHeight = isConifer ? 10.5 * hMul : 2.3 + 2.4 * (cover / 7);
        const height = baseHeight * size * (level === 1 ? 1.1 : 1) * shape[0];
        const baseWidth = isConifer ? 4.2 * wMul : 3.4 + 0.8 * (cover / 7);
        const girth = 0.9 + 0.2 * hash(c + 31 * k, r + 7, seed + 71);
        const width = baseWidth * size * crown * girth * shape[1];
        const yaw = hash(c, r + k, seed + 67) * Math.PI * 2;
        const buf = isConifer ? conifer : broad;
        const o = (isConifer ? nc : nb) * TREE_STRIDE;
        buf[o] = x;
        buf[o + 1] = y;
        buf[o + 2] = height;
        buf[o + 3] = width;
        buf[o + 4] = yaw;
        buf[o + 5] = tint;
        buf[o + 6] = species;
        if (isConifer) nc++;
        else nb++;
      }
    }
  }
  return { conifer: conifer.subarray(0, nc * TREE_STRIDE), broad: broad.subarray(0, nb * TREE_STRIDE), nConifer: nc, nBroad: nb };
}
