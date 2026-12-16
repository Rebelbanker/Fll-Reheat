import { inflate } from './blobs';

/**
 * Buildings of one tile, as columns (see tools/world/build_buildings.py for the exact layout and units).
 *   x, y: 0.2 m steps from the tile's west and north edges (y grows southwards)   z: ground height, 5 cm steps, offset by hOffset
 *   w, l: width and length, 0.25 m steps     h: height, 0.5 m steps     a: long-side direction, 256ths of 180 degrees (0 = east)
 *   c: colour index into the palette         f: bits 0-1 size class, bit 2 pitched roof
 */
export interface BuildingTile {
  tx: number;
  ty: number;
  n: number;
  x: Uint16Array;
  y: Uint16Array;
  z: Uint16Array;
  w: Uint16Array;
  l: Uint16Array;
  h: Uint8Array;
  a: Uint8Array;
  c: Uint8Array;
  f: Uint8Array;
}

export async function parseBuildingTile(tx: number, ty: number, zipped: Uint8Array): Promise<BuildingTile> {
  const raw = await inflate(zipped);
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const n = view.getUint32(0, true);
  let at = 4;
  const u16 = (): Uint16Array => {
    const out = new Uint16Array(n);
    for (let i = 0; i < n; i++) out[i] = view.getUint16(at + i * 2, true);
    at += n * 2;
    return out;
  };
  const u8 = (): Uint8Array => {
    const out = raw.slice(at, at + n);
    at += n;
    return out;
  };
  const tile = { tx, ty, n, x: u16(), y: u16(), z: u16(), w: u16(), l: u16(), h: u8(), a: u8(), c: u8(), f: u8() };
  if (at !== raw.byteLength) throw new Error(`A building file has the wrong length (tile ${tx},${ty}): read ${at} of ${raw.byteLength} bytes.`);
  return tile;
}

/** The packed file holding every tile's buildings: u32 count, then per tile u8 tx, u8 ty, u32 length, zlib bytes. */
export async function parseBuildingPack(bytes: Uint8Array): Promise<BuildingTile[]> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(0, true);
  let at = 4;
  const jobs: Array<Promise<BuildingTile>> = [];
  for (let i = 0; i < count; i++) {
    const tx = view.getUint8(at);
    const ty = view.getUint8(at + 1);
    const len = view.getUint32(at + 2, true);
    at += 6;
    jobs.push(parseBuildingTile(tx, ty, bytes.subarray(at, at + len)));
    at += len;
  }
  return Promise.all(jobs);
}
