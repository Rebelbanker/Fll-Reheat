import { BufferAttribute, BufferGeometry } from 'three';
import { loadBinary } from '../data/binary';
import packedUrl from '../../content/flora/trees.bin?url';
import table from '../../content/flora/trees.json';

// The tree models grown with EZ-Tree (ADR-105): tools/flora/bake_trees.mjs makes them ahead of time, this unpacks them. Each kind has a few
// variants and three levels that share one skeleton: `close` (every spray of leaves, 3,000 to 5,000 triangles), `mid` (about 600) and `near`
// (about 150, what the woods out to a kilometre are drawn with). Same rules as treeModels.ts: 1 tall, crown 1 wide, light and shade in the
// vertex colours, whose fourth number is 1 on leaves and 0 on bark. Their pictures are in content/textures/tree-atlas.webp.

export type BakedKind = keyof typeof table;
export type BakedLevel = 'close' | 'mid' | 'near';
export const BAKED_VARIANTS = 2;

let packed: ArrayBuffer | null = null;
const cache = new Map<string, BufferGeometry>();

/** Call before the woods are made. Without it (tests, the Low level, a failed download) they are drawn with the simple models. */
export async function loadBakedTrees(): Promise<void> {
  packed ??= await loadBinary(packedUrl, 'tree model');
}

export function bakedTree(kind: BakedKind, level: BakedLevel, variant = 0): BufferGeometry | null {
  if (!packed) return null;
  const key = `${kind}:${level}:${variant}`;
  let g = cache.get(key);
  if (!g) {
    const m = table[kind][variant]![level];
    g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(Float32Array.from(new Int16Array(packed, m.pos, m.v * 3), (x) => x / 16383), 3));
    g.setAttribute('uv', new BufferAttribute(Float32Array.from(new Int16Array(packed, m.uv, m.v * 2), (x) => x / 16383), 2));
    g.setAttribute('normal', new BufferAttribute(Float32Array.from(new Int8Array(packed, m.nrm, m.v * 3), (x) => x / 127), 3));
    g.setAttribute('color', new BufferAttribute(new Uint8Array(packed, m.col, m.v * 4).slice(), 4, true));
    g.setIndex(new BufferAttribute(new Uint16Array(packed, m.idx, m.i).slice(), 1));
    g.computeBoundingSphere();
    cache.set(key, g);
  }
  return g;
}

/** Triangles of a model, with or without an index. */
export const triangles = (g: BufferGeometry): number => (g.index ?? g.getAttribute('position')).count / 3;
