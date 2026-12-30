import { GROUND, LC_CELLS, lcClass } from './landcover';
import { SHORE_POSTS } from './shore';

// Which parts of a coastal or lake tile really have water in them. The ground shader that can draw sea and lakes is much larger than the plain land
// one, and a GPU pays for that size on dry ground too (about 2.5 ms a frame on High over Reykjavik, measured on an M2 Max, 2026-12-23). So a tile's
// triangles are sorted into dry ones, drawn with the land shader, and the rest, drawn with the water shader. Both draw dry ground the same.

/** The tile is judged in squares, this many each way (100 m on a 12.8 km tile). */
export const WATER_CELLS = 128;

/** Shore distances (bytes, SHORE_OFFSET = the water's edge) above this are not "at least 60 m inland". */
const DRY_BYTE = 0;

/**
 * Summed table of the squares that hold water or lie next to one that does: entry (r, c) counts the wet squares north of row r and west of column c.
 * `shoreBytes`: the tile's shoreline map, or null; `landBytes`: its ground-cover map when the tile draws lakes, or null.
 */
export function waterTable(shoreBytes: Uint8Array | null, landBytes: Uint8Array | null): Uint32Array {
  const n = WATER_CELLS;
  const raw = new Uint8Array(n * n);
  if (shoreBytes) {
    const k = (SHORE_POSTS - 1) / n;
    for (let r = 0; r < SHORE_POSTS; r++) {
      const cr = Math.min(Math.floor(r / k), n - 1);
      const row = r * SHORE_POSTS;
      for (let c = 0; c < SHORE_POSTS; c++) if (shoreBytes[row + c]! > DRY_BYTE) raw[cr * n + Math.min(Math.floor(c / k), n - 1)] = 1;
    }
  }
  if (landBytes) {
    const k = LC_CELLS / n;
    for (let r = 0; r < LC_CELLS; r++) {
      const cr = Math.floor(r / k);
      const row = r * LC_CELLS;
      for (let c = 0; c < LC_CELLS; c++) if (lcClass(landBytes[row + c]!) === GROUND.water) raw[cr * n + Math.floor(c / k)] = 1;
    }
  }
  // One square of margin all round: lake edges are smoothed over 20 m and the shore map is read between its posts.
  const table = new Uint32Array((n + 1) * (n + 1));
  for (let r = 0; r < n; r++) {
    let run = 0;
    for (let c = 0; c < n; c++) {
      let wet = 0;
      for (let y = Math.max(r - 1, 0); y <= Math.min(r + 1, n - 1) && !wet; y++) {
        for (let x = Math.max(c - 1, 0); x <= Math.min(c + 1, n - 1); x++) if (raw[y * n + x]) { wet = 1; break; }
      }
      run += wet;
      table[(r + 1) * (n + 1) + c + 1] = table[r * (n + 1) + c + 1]! + run;
    }
  }
  return table;
}

/**
 * Sorts a tile mesh's triangles in place: first those that touch no wet square and no sea post, then the rest. Returns how many indices the dry part has.
 * `positions` are metres from the tile's centre (x east, z south), `sea` is 1 on water posts.
 */
export function sortDryFirst(indices: Uint16Array, positions: Float32Array, sea: Float32Array, table: Uint32Array, tileM: number): number {
  const n = WATER_CELLS;
  const w = n + 1;
  const cellOf = (m: number): number => Math.min(Math.max(Math.floor(((m + tileM / 2) / tileM) * n), 0), n - 1);
  const wetPart = new Uint16Array(indices.length);
  let dry = 0;
  let wet = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i]!, b = indices[i + 1]!, c = indices[i + 2]!;
    let isWet = sea[a]! > 0 || sea[b]! > 0 || sea[c]! > 0;
    if (!isWet) {
      const ax = positions[a * 3]!, bx = positions[b * 3]!, cx = positions[c * 3]!;
      const az = positions[a * 3 + 2]!, bz = positions[b * 3 + 2]!, cz = positions[c * 3 + 2]!;
      const c0 = cellOf(Math.min(ax, bx, cx)), c1 = cellOf(Math.max(ax, bx, cx)) + 1;
      const r0 = cellOf(Math.min(az, bz, cz)), r1 = cellOf(Math.max(az, bz, cz)) + 1;
      isWet = table[r1 * w + c1]! - table[r0 * w + c1]! - table[r1 * w + c0]! + table[r0 * w + c0]! > 0;
    }
    if (isWet) {
      wetPart[wet++] = a; wetPart[wet++] = b; wetPart[wet++] = c;
    } else {
      indices[dry++] = a; indices[dry++] = b; indices[dry++] = c;
    }
  }
  indices.set(wetPart.subarray(0, wet), dry);
  return dry;
}
