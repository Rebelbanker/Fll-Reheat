import type { BlobSource } from './blobs';
import { DETAIL_REACH } from './detailReach';
import { WorldGrid } from './grid';
import { TiledHeights, decodeHeights } from './heights';
import { levelInlandVoids } from './lakes';

export interface StreamerOptions {
  /** Fine height tiles are kept loaded within this distance of the aircraft (the sim relies on them). */
  heightRadiusM: number;
  /** Detail photo tiles are kept within this distance. */
  imageryRadiusM: number;
  /** Ground-cover maps (what the ground is made of, and where trees grow) are kept within this distance. */
  landcoverRadiusM: number;
  /** 20 m detail height tiles (world/d/, Build C2) are kept within this distance; 0 = never load them. Optional: older world folders have none. */
  detailRadiusM?: number;
  /** Files loading at the same time. */
  maxInFlight: number;
  /** Also keep tiles loaded where the aircraft will be this many seconds from now. */
  lookAheadS: number;
}

export const DEFAULT_STREAMER: StreamerOptions = { heightRadiusM: 28000, imageryRadiusM: 42000, landcoverRadiusM: Math.round(9000 * Math.max(1, DETAIL_REACH)), detailRadiusM: 28000, maxInFlight: 4, lookAheadS: 25 };

/** Around every radar and missile site on land the fine heights stay loaded this far out, wherever the aircraft is: the hills close to a radar decide what it sees. */
export const SITE_HEIGHTS_M = 10_000;

/** Photos closer than this are the sharp ones and load before ground cover and 20 m detail; the mid-size photos beyond it load last. */
const NEAR_IMAGERY_M = 18000;

type Kind = 'h' | 'i' | 'l' | 'd' | 'f';
interface Job {
  kind: Kind;
  tx: number;
  ty: number;
  dist: number;
}

/**
 * Keeps the right height and photo tiles loaded around the aircraft, loading the nearest first and dropping far ones.
 * Nothing here draws anything: the terrain renderer reads `imagery` and the sim reads `heights`.
 */
export class WorldStreamer {
  /** Detail photo bytes (WebP) of nearby tiles, by tile key. */
  readonly imagery = new Map<number, Uint8Array>();
  onImageryLoaded?: (key: number) => void;
  onImageryDropped?: (key: number) => void;
  /** Packed ground-cover maps (see landcover.ts) of nearby tiles, by tile key. Empty when the world folder has none. */
  readonly landcover = new Map<number, Uint8Array>();
  onLandcoverLoaded?: (key: number) => void;
  onLandcoverDropped?: (key: number) => void;
  /** Packed 20 m detail height tiles (see detail.ts) of nearby tiles, by tile key. Empty when the world folder has none. */
  readonly detail = new Map<number, Uint8Array>();
  /**
   * Packed 10 m near heights (world/d10/, Build C2b) of the tiles right around the aircraft, by tile key. Only the near ground mesh uses
   * them; empty until the terrain asks for them with setFineRadius() (High mountain mesh only) or when the world folder has none.
   */
  readonly fine = new Map<number, Uint8Array>();
  private fineRadiusM = 0;
  private fineAvailable = true;
  private fineEverLoaded = false;
  private fineMisses = 0;
  /** False once a detail file is missing before any has loaded: the folder predates Build C2, so stop asking for them. */
  private detailAvailable = true;
  private detailEverLoaded = false;

  private state = new Map<string, 'loading' | 'loaded' | 'missing'>();
  private jobs: Job[] = [];
  private inFlight = 0;
  private lastPlanX = Number.NaN;
  private lastPlanY = Number.NaN;
  private failures: string[] = [];
  /** Keys of the tiles around the sites (see keepHeightsNear). */
  private siteTiles = new Set<number>();

  constructor(
    readonly grid: WorldGrid,
    readonly heights: TiledHeights,
    private source: BlobSource,
    private opts: StreamerOptions = DEFAULT_STREAMER,
  ) {}

  get loading(): number {
    return this.inFlight;
  }

  get problems(): string[] {
    return this.failures;
  }

  /** Keep the 10 m near tiles loaded within this distance (0 = never). The plan is redone on the next update. */
  setFineRadius(m: number): void {
    this.fineRadiusM = Math.max(0, m);
    this.lastPlanX = Number.NaN;
  }

  /** Keep the fine heights around these points loaded, for line of sight. They load last, after everything around the aircraft. Call again when the points change. */
  keepHeightsNear(points: ReadonlyArray<{ x: number; y: number }>): void {
    const g = this.grid;
    const keep = new Set<number>();
    for (const t of g.land.values()) {
      if (points.some((p) => g.distanceToTile(t.tx, t.ty, p.x, p.y) < SITE_HEIGHTS_M)) keep.add(g.key(t.tx, t.ty));
    }
    if (keep.size === this.siteTiles.size && [...keep].every((k) => this.siteTiles.has(k))) return;
    this.siteTiles = keep;
    this.lastPlanX = Number.NaN;
  }

  /** Call every frame with the aircraft position and velocity (world axes: x east, y north). Cheap when nothing has changed. */
  update(x: number, y: number, vx = 0, vy = 0): void {
    const moved = Math.hypot(x - this.lastPlanX, y - this.lastPlanY);
    if (!(moved < 300)) {
      this.plan(x, y, vx, vy);
      this.evict(x, y, vx, vy);
    }
    this.pump();
  }

  /** Load everything near a start point before the game begins. Resolves when all of it is in. */
  async preload(x: number, y: number, heightRadiusM = 14000, imageryRadiusM = 9000, landcoverRadiusM = 6000, detailRadiusM = 6000): Promise<void> {
    const wanted = this.collect([[x, y]], heightRadiusM, imageryRadiusM, landcoverRadiusM, Math.min(detailRadiusM, this.detailRadius));
    await Promise.all(wanted.map((job) => this.run(job)));
  }

  private probes(x: number, y: number, vx: number, vy: number): Array<[number, number]> {
    const ahead = this.opts.lookAheadS;
    return Math.hypot(vx, vy) > 20 ? [[x, y], [x + vx * ahead, y + vy * ahead]] : [[x, y]];
  }

  private get detailRadius(): number {
    return this.detailAvailable ? (this.opts.detailRadiusM ?? 0) : 0;
  }

  private collect(points: Array<[number, number]>, heightR: number, imageryR: number, landcoverR = this.opts.landcoverRadiusM, detailR = this.detailRadius): Job[] {
    const out: Job[] = [];
    const g = this.grid;
    for (const t of g.land.values()) {
      let d = Infinity;
      for (const [px, py] of points) d = Math.min(d, g.distanceToTile(t.tx, t.ty, px, py));
      if (d < heightR) out.push({ kind: 'h', tx: t.tx, ty: t.ty, dist: d });
      if (d < imageryR) out.push({ kind: 'i', tx: t.tx, ty: t.ty, dist: d });
      if (d < landcoverR) out.push({ kind: 'l', tx: t.tx, ty: t.ty, dist: d });
      if (d < detailR) out.push({ kind: 'd', tx: t.tx, ty: t.ty, dist: d });
      if (this.fineAvailable && d < this.fineRadiusM) out.push({ kind: 'f', tx: t.tx, ty: t.ty, dist: d });
    }
    // Heights first (the sim needs them), then photos, then ground cover, then the 20 m shading detail; nearest first within each.
    // Photos out beyond the sharp band (the mid-size photos of the level 2 terrain, 16 to 40 km) come last so they never delay what is near.
    const order = { h: 0, i: 1, l: 2, d: 3, f: 3.5 };
    const rank = (j: Job) => (j.kind === 'i' && j.dist >= NEAR_IMAGERY_M ? 4 : order[j.kind]);
    out.sort((a, b) => rank(a) - rank(b) || a.dist - b.dist);
    return out;
  }

  private plan(x: number, y: number, vx: number, vy: number): void {
    this.lastPlanX = x;
    this.lastPlanY = y;
    this.jobs = this.collect(this.probes(x, y, vx, vy), this.opts.heightRadiusM, this.opts.imageryRadiusM);
    for (const t of this.grid.land.values()) if (this.siteTiles.has(this.grid.key(t.tx, t.ty))) this.jobs.push({ kind: 'h', tx: t.tx, ty: t.ty, dist: Infinity });
  }

  private evict(x: number, y: number, vx: number, vy: number): void {
    const g = this.grid;
    const points = this.probes(x, y, vx, vy);
    const dist = (tx: number, ty: number) => Math.min(...points.map(([px, py]) => g.distanceToTile(tx, ty, px, py)));
    for (const t of g.land.values()) {
      const key = g.key(t.tx, t.ty);
      const hid = `h${key}`;
      const iid = `i${key}`;
      const lid = `l${key}`;
      const did = `d${key}`;
      const fid = `f${key}`;
      if (this.state.get(fid) === 'loaded' && dist(t.tx, t.ty) > this.fineRadiusM * 1.35 + 2000) {
        this.fine.delete(key);
        this.state.delete(fid);
      }
      if (this.state.get(hid) === 'loaded' && !this.siteTiles.has(key) && dist(t.tx, t.ty) > this.opts.heightRadiusM * 1.35) {
        this.heights.drop(t.tx, t.ty);
        this.state.delete(hid);
      }
      if (this.state.get(iid) === 'loaded' && dist(t.tx, t.ty) > this.opts.imageryRadiusM * 1.35) {
        this.imagery.delete(key);
        this.state.delete(iid);
        this.onImageryDropped?.(key);
      }
      if (this.state.get(lid) === 'loaded' && dist(t.tx, t.ty) > this.opts.landcoverRadiusM * 1.35) {
        this.landcover.delete(key);
        this.state.delete(lid);
        this.onLandcoverDropped?.(key);
      }
      if (this.state.get(did) === 'loaded' && dist(t.tx, t.ty) > (this.opts.detailRadiusM ?? 0) * 1.35) {
        this.detail.delete(key);
        this.state.delete(did);
      }
    }
  }

  private pump(): void {
    if (this.inFlight >= this.opts.maxInFlight) return;
    for (const job of this.jobs) {
      if (this.inFlight >= this.opts.maxInFlight) break;
      if (this.state.has(this.id(job))) continue;
      if (job.kind === 'd' && !this.detailAvailable) continue;
      if (job.kind === 'f' && !this.fineAvailable) continue;
      void this.run(job);
    }
  }

  private id(job: Job): string {
    return `${job.kind}${this.grid.key(job.tx, job.ty)}`;
  }

  private async run(job: Job): Promise<void> {
    const id = this.id(job);
    if (this.state.has(id)) return;
    this.state.set(id, 'loading');
    this.inFlight++;
    const g = this.grid;
    const key = g.key(job.tx, job.ty);
    try {
      const path =
        job.kind === 'h' ? `h/h_${job.tx}_${job.ty}.js`
        : job.kind === 'i' ? `i/i_${job.tx}_${job.ty}.js`
        : job.kind === 'd' ? `d/d_${job.tx}_${job.ty}.js`
        : job.kind === 'f' ? `d10/d10_${job.tx}_${job.ty}.js`
        : `lc/lc_${job.tx}_${job.ty}.js`;
      const bytes = await this.source.fetchBlob(path);
      if (!bytes) {
        this.state.set(id, 'missing');
        // Ground cover and the 20 m detail are optional (an older world folder has none); a missing height or photo file is a real problem.
        if (job.kind === 'd') {
          if (!this.detailEverLoaded) this.detailAvailable = false;
        } else if (job.kind === 'f') {
          // The 10 m pack is optional and may cover only part of the country: stop asking only if none was ever found.
          if (!this.fineEverLoaded && ++this.fineMisses >= 4) this.fineAvailable = false;
        }
        else if (job.kind !== 'l') this.failures.push(`${path} is missing`);
        return;
      }
      if (job.kind === 'h') {
        const posts = await decodeHeights(bytes, g.posts, g.posts, g.index);
        levelInlandVoids(posts, g.posts, g.posts); // no-data lakes: sea-level pits become flat water at their shore height
        this.heights.set(job.tx, job.ty, posts);
      } else if (job.kind === 'f') {
        this.fine.set(key, bytes);
        this.fineEverLoaded = true;
      } else if (job.kind === 'd') {
        this.detail.set(key, bytes);
        this.detailEverLoaded = true;
      } else if (job.kind === 'l') {
        this.landcover.set(key, bytes);
        this.onLandcoverLoaded?.(key);
      } else {
        this.imagery.set(key, bytes);
        this.onImageryLoaded?.(key);
      }
      this.state.set(id, 'loaded');
    } catch (err) {
      this.state.set(id, 'missing');
      this.failures.push(`${id}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.inFlight--;
      this.pump();
    }
  }
}
