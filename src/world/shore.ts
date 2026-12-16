import { inflate } from './blobs';
import type { WorldGrid } from './grid';

// The shoreline map. For every tile that touches the sea there is a grid of 801 x 801 signed distances (tools/world/build_shore.py):
// metres to the water's edge on a 16 m grid, positive in the sea, negative on land, zero at the edge. The land mesh only has a post
// every 64 m or coarser, so it cannot place the coast; this map can, to a few metres, and the pixel shader reads it to draw the
// exact edge. The mesh uses it too, to decide which triangles are land, which are near the shore, and which are open water.

export const SHORE_POSTS = 801;
export const SHORE_POST_M = 16;
/** Byte value of distance 0. Land reaches 60 m inland, the sea 195 m offshore, one byte per metre. */
export const SHORE_OFFSET = 60;
/** Farthest offshore distance the map can hold (a byte, less the land offset): deeper water all reads this. */
export const SHORE_MAX_SEA_M = 255 - SHORE_OFFSET;
/** Shore effects (foam, shallow-water tint) fade out by this distance offshore. */
export const SHORE_EFFECT_M = 110;
/** Open-water triangles closer to land than this (plus a cell) are kept, so the effects have a mesh to be drawn on. */
export const SHORE_KEEP_M = 150;

/** The shore pack: u32 header length, JSON header {"tiles": {"tx_ty": [offset, length]}}, then the zlib blobs back to back. */
export function parseShorePack(bytes: Uint8Array, grid: WorldGrid): Map<number, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerLen = view.getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + headerLen))) as { tiles: Record<string, [number, number]> };
  const base = 4 + headerLen;
  const out = new Map<number, Uint8Array>();
  for (const [name, [offset, length]] of Object.entries(header.tiles)) {
    const [tx, ty] = name.split('_').map(Number) as [number, number];
    out.set(grid.key(tx, ty), bytes.subarray(base + offset, base + offset + length));
  }
  return out;
}

/** Unpacks one tile: inflate, then undo the row delta coding (each byte is the step from its left neighbour, wrapping). */
export async function decodeShore(packed: Uint8Array): Promise<ShoreField> {
  const raw = await inflate(packed);
  if (raw.length !== SHORE_POSTS * SHORE_POSTS) throw new Error(`A shoreline tile has ${raw.length} bytes, expected ${SHORE_POSTS * SHORE_POSTS}.`);
  for (let r = 0; r < SHORE_POSTS; r++) {
    let run = 0;
    const row = r * SHORE_POSTS;
    for (let c = 0; c < SHORE_POSTS; c++) {
      run = (run + raw[row + c]!) & 255;
      raw[row + c] = run;
    }
  }
  return new ShoreField(raw);
}

export class ShoreField {
  /** Row 0 is the north edge of the tile; byte = distance in metres + SHORE_OFFSET. */
  constructor(readonly bytes: Uint8Array) {}

  /** Signed distance in metres (positive = sea) at a point given in metres east of the tile's west edge and south of its north edge. */
  distanceAt(xFromWest: number, yFromNorth: number): number {
    const last = SHORE_POSTS - 1;
    const fx = Math.min(Math.max(xFromWest / SHORE_POST_M, 0), last);
    const fy = Math.min(Math.max(yFromNorth / SHORE_POST_M, 0), last);
    const c0 = Math.min(Math.floor(fx), last - 1);
    const r0 = Math.min(Math.floor(fy), last - 1);
    const tx = fx - c0;
    const ty = fy - r0;
    const b = this.bytes;
    const i = r0 * SHORE_POSTS + c0;
    const top = b[i]! * (1 - tx) + b[i + 1]! * tx;
    const bottom = b[i + SHORE_POSTS]! * (1 - tx) + b[i + SHORE_POSTS + 1]! * tx;
    return top * (1 - ty) + bottom * ty - SHORE_OFFSET;
  }
}
