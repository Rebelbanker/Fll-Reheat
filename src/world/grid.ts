// The tile grid of the whole-Iceland world. The numbers come from world/index.js (written by tools/world/pack_world.py), so the
// game never hard-codes them. Frame: the sim's local plane (x east, y north, metres). Tile (tx, ty): tx counts east from the
// western edge, ty counts SOUTH from the northern edge.

export interface WorldIndex {
  version: number;
  originLat: number;
  originLon: number;
  tileM: number;
  x0: number;
  y1: number;
  nx: number;
  ny: number;
  postM: number;
  posts: number;
  coarseM: number;
  coarseCells: number;
  hOffset: number;
  hStep: number;
  imgPx: number;
  imgBorder: number;
  ovPx: number;
  /** "tx_ty" -> [lowest, highest] ground height in metres, for every tile that has land (and so a height file). */
  tiles: Record<string, [number, number]>;
  /** Overall tint per building colour index. */
  palette: string[];
  credits: string[];
  /** The map is cut out of a continent: apron.js and apron_i.js hold the land round it, and there is no sea. */
  apron?: boolean;
}

export class WorldGrid {
  readonly tileM: number;
  readonly x0: number;
  readonly y1: number;
  readonly nx: number;
  readonly ny: number;
  readonly postM: number;
  readonly posts: number;
  /** Keys of the tiles that have land. A tile that is not in here is open sea. */
  readonly land = new Map<number, { tx: number; ty: number; min: number; max: number }>();

  constructor(readonly index: WorldIndex) {
    this.tileM = index.tileM;
    this.x0 = index.x0;
    this.y1 = index.y1;
    this.nx = index.nx;
    this.ny = index.ny;
    this.postM = index.postM;
    this.posts = index.posts;
    for (const [name, range] of Object.entries(index.tiles)) {
      const [a, b] = name.split('_');
      const tx = Number(a);
      const ty = Number(b);
      this.land.set(this.key(tx, ty), { tx, ty, min: range[0], max: range[1] });
    }
  }

  key(tx: number, ty: number): number {
    return ty * this.nx + tx;
  }

  tileX(x: number): number {
    return Math.floor((x - this.x0) / this.tileM);
  }

  tileY(y: number): number {
    return Math.floor((this.y1 - y) / this.tileM);
  }

  inGrid(tx: number, ty: number): boolean {
    return tx >= 0 && ty >= 0 && tx < this.nx && ty < this.ny;
  }

  west(tx: number): number {
    return this.x0 + tx * this.tileM;
  }

  north(ty: number): number {
    return this.y1 - ty * this.tileM;
  }

  centreX(tx: number): number {
    return this.west(tx) + this.tileM / 2;
  }

  centreY(ty: number): number {
    return this.north(ty) - this.tileM / 2;
  }

  hasLand(tx: number, ty: number): boolean {
    return this.land.has(this.key(tx, ty));
  }

  /** Metres from a point to the nearest point of a tile's square (0 when the point is inside it). */
  distanceToTile(tx: number, ty: number, x: number, y: number): number {
    const west = this.west(tx);
    const north = this.north(ty);
    const dx = Math.max(west - x, 0, x - (west + this.tileM));
    const dy = Math.max(north - this.tileM - y, 0, y - north);
    return Math.hypot(dx, dy);
  }
}
