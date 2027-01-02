import { inflate } from './blobs';

// The ground-cover map: what the ground is made of at every 20 m cell of a tile (tools/world/build_landcover.py). From ESA WorldCover
// and Iceland's own forest map. The terrain shader reads it to pick close-up detail (grass tufts, moss cushions, gravel, lava rock,
// snow) and the tree planter reads it to know where the forests are.

export const LC_CELLS = 640;
export const LC_CELL_M = 20;

export const GROUND = {
  none: 0,
  grass: 1,
  moss: 2,
  bare: 3,
  snow: 4,
  wetland: 5,
  shrub: 6,
  forest: 7,
  field: 8,
  built: 9,
  water: 10,
  /** The flat clay floor of a dry lake (desert maps only). */
  playa: 11,
} as const;

/** Ground class (0-11) of a ground-cover byte. */
export function lcClass(b: number): number {
  return b & 15;
}

/** Tree canopy cover 0 (none) to 7 (full) of a ground-cover byte. */
export function lcCover(b: number): number {
  return (b >> 4) & 7;
}

/** True when the trees of a cell are conifers (spruce, pine, larch), false for broadleaved (birch, willow, poplar). */
export function lcConifer(b: number): boolean {
  return (b & 128) !== 0;
}

/** Unpacks one tile: inflate, then undo the row delta coding (each byte is the step from its left neighbour, wrapping). */
export async function decodeLandCover(packed: Uint8Array): Promise<LandCoverField> {
  const raw = await inflate(packed);
  if (raw.length !== LC_CELLS * LC_CELLS) throw new Error(`A ground-cover tile has ${raw.length} bytes, expected ${LC_CELLS * LC_CELLS}.`);
  for (let r = 0; r < LC_CELLS; r++) {
    let run = 0;
    const row = r * LC_CELLS;
    for (let c = 0; c < LC_CELLS; c++) {
      run = (run + raw[row + c]!) & 255;
      raw[row + c] = run;
    }
  }
  return new LandCoverField(raw);
}

export class LandCoverField {
  /** Row 0 is the north edge of the tile. */
  constructor(readonly bytes: Uint8Array) {}

  /** The byte of the cell holding a point given in metres east of the tile's west edge and south of its north edge. */
  at(xFromWest: number, yFromNorth: number): number {
    const c = Math.min(Math.max(Math.floor(xFromWest / LC_CELL_M), 0), LC_CELLS - 1);
    const r = Math.min(Math.max(Math.floor(yFromNorth / LC_CELL_M), 0), LC_CELLS - 1);
    return this.bytes[r * LC_CELLS + c]!;
  }
}
