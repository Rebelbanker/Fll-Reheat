// The sea is not the same everywhere: the wind changes across a front, land shelters the water behind it, and a fjord is calm while the
// open sea outside it is rough. This keeps a small map of that round the camera (256 km across, one cell every 2 km) for the ocean
// shader. No graphics code here, so it can be tested.
//
// Each cell holds, for the water there:
//   R  the wind that makes whitecaps (m/s): the local wind, less where it has only just left the land (short waves, little breaking)
//   GB the way the wind blows (three.js x east, z south); the length is how much of the middle-sized waves is there (0..1)
//   A  how much of the longest waves and the swell is there (1 = open sea in the camera's wind)
//
// Shelter comes from FETCH, the distance the wind has blown over water. It is found by sweeping the map once downwind: a cell's fetch is
// that of the cell upwind of it plus one cell, and zero on land. The swell's shelter is swept the same way along the swell's own heading.
// The map is refilled a few rows per frame into a second copy and then swapped, so no single frame pays for it.

import { foamCoverage } from './oceanSpectrum';

export const FIELD_N = 128;
export const FIELD_CELL_M = 2000;
export const FIELD_SPAN_M = FIELD_N * FIELD_CELL_M;
/** Fetch counted for a sea with no land upwind on the map, metres. */
export const FETCH_OPEN_M = 400_000;
/** Distance behind land over which swell bends back in and the sea is fully open to it again. */
const SWELL_RECOVER_M = 90_000;
/** Swell that still gets round behind a coast. */
const SWELL_LEAK = 0.12;

export interface SurfaceWind {
  /** Way the air moves, m/s, east and north. */
  east: number;
  north: number;
}

export interface SeaFieldInput {
  windAt: (eastM: number, northM: number) => SurfaceWind;
  /** Ground height, metres; at or below half a metre is water. */
  groundAt: (eastM: number, northM: number) => number;
  /** Wind at the camera the big waves are built for, m/s. */
  windMs: number;
  /** Height of the swell and the bearing it comes from. */
  swellHsM: number;
  swellFromDeg: number;
}

/** How much of the waves of each size a wind has raised after blowing over `fetchM` of water, and how much of its whitecapping. */
export function fetchGrowth(fetchM: number): { long: number; middle: number; foamWind: number } {
  const f = Math.max(fetchM, 0);
  return {
    long: Math.min(1, Math.pow(f / 200_000, 0.42)),
    middle: Math.max(0.12, Math.min(1, Math.pow(f / 12_000, 0.35))),
    foamWind: Math.max(0.3, Math.min(1, Math.pow(f / 25_000, 0.25))),
  };
}

/** Significant height of the waves the wind raises in the open sea (the same law as the spectrum's). */
export const windSeaHs = (windMs: number): number => 0.0246 * 0.85 * windMs * windMs;

export class SeaField {
  /** The finished map, FIELD_N x FIELD_N x RGBA, row 0 = north (three.js z rises southward). */
  data = new Float32Array(FIELD_N * FIELD_N * 4);
  /** Goes up by one each time `data` is replaced. */
  version = 0;
  /** West and north edges of the finished map: three.js x and z of the corner. */
  minX = -FIELD_SPAN_M / 2;
  minZ = -FIELD_SPAN_M / 2;

  private back = new Float32Array(FIELD_N * FIELD_N * 4);
  private east = new Float32Array(FIELD_N * FIELD_N);
  private south = new Float32Array(FIELD_N * FIELD_N);
  private land = new Uint8Array(FIELD_N * FIELD_N);
  private fetch = new Float32Array(FIELD_N * FIELD_N);
  private shelter = new Float32Array(FIELD_N * FIELD_N);
  /** Next row to fill, or -1 when resting; past the last row come the two sweeps and the sum, one per frame. */
  private row = -1;
  private swellX = 1;
  private swellZ = 0;
  private nextMinX = 0;
  private nextMinZ = 0;
  private idleS = 0;

  /** The same sea everywhere (before the first fill, and where there is no world). */
  fillUniform(windMs: number, dirX: number, dirZ: number): void {
    for (let i = 0; i < this.data.length; i += 4) {
      this.data[i] = windMs;
      this.data[i + 1] = dirX;
      this.data[i + 2] = dirZ;
      this.data[i + 3] = 1;
    }
    this.version++;
  }

  /** Work the whole map out at once (at the start, and after a jump). */
  fillNow(x: number, z: number, input: SeaFieldInput): void {
    this.begin(x, z);
    while (this.row >= 0) this.step(input, FIELD_N);
  }

  /** Do a little work each frame. A finished map rests for `restS` seconds before the next one is started. */
  update(x: number, z: number, dtS: number, input: SeaFieldInput, rows = 2, restS = 1.5): void {
    const mid = FIELD_SPAN_M / 2;
    if (Math.max(Math.abs(x - this.minX - mid), Math.abs(z - this.minZ - mid)) > FIELD_SPAN_M * 0.3) {
      this.fillNow(x, z, input);
      return;
    }
    if (this.row < 0) {
      this.idleS += dtS;
      if (this.idleS < restS) return;
      this.begin(x, z);
    }
    this.step(input, rows);
  }

  /** Smooth read of the finished map: [foam wind, dirX * middle, dirZ * middle, long]. */
  sample(x: number, z: number): [number, number, number, number] {
    const clampIdx = (v: number) => Math.min(FIELD_N - 1, Math.max(0, v));
    const px = clampIdx((x - this.minX) / FIELD_CELL_M - 0.5);
    const pz = clampIdx((z - this.minZ) / FIELD_CELL_M - 0.5);
    const x0 = Math.floor(px);
    const z0 = Math.floor(pz);
    const x1 = clampIdx(x0 + 1);
    const z1 = clampIdx(z0 + 1);
    const fx = px - x0;
    const fz = pz - z0;
    const at = (c: number) => {
      const d = this.data;
      const a = d[(z0 * FIELD_N + x0) * 4 + c]! * (1 - fx) + d[(z0 * FIELD_N + x1) * 4 + c]! * fx;
      const b = d[(z1 * FIELD_N + x0) * 4 + c]! * (1 - fx) + d[(z1 * FIELD_N + x1) * 4 + c]! * fx;
      return a * (1 - fz) + b * fz;
    };
    return [at(0), at(1), at(2), at(3)];
  }

  private begin(x: number, z: number): void {
    const snap = (v: number) => Math.round(v / FIELD_CELL_M) * FIELD_CELL_M - FIELD_SPAN_M / 2;
    this.nextMinX = snap(x);
    this.nextMinZ = snap(z);
    this.row = 0;
    this.idleS = 0;
  }

  private step(input: SeaFieldInput, rows: number): void {
    const n = FIELD_N;
    if (this.row >= n) {
      this.finish(input);
      return;
    }
    const end = Math.min(n, this.row + rows);
    for (; this.row < end; this.row++) {
      const z = this.nextMinZ + (this.row + 0.5) * FIELD_CELL_M;
      for (let c = 0; c < n; c++) {
        const x = this.nextMinX + (c + 0.5) * FIELD_CELL_M;
        const i = this.row * n + c;
        const w = input.windAt(x, -z);
        this.east[i] = w.east;
        this.south[i] = -w.north;
        this.land[i] = input.groundAt(x, -z) > 0.5 ? 1 : 0;
      }
    }
  }

  private finish(input: SeaFieldInput): void {
    const n = FIELD_N;
    if (this.row === n) this.sweepFetch();
    else if (this.row === n + 1) this.sweepSwell(input);
    else {
      this.compose(input);
      return;
    }
    this.row++;
  }

  private sweepFetch(): void {
    const n = FIELD_N;
    // The mean wind decides which corner the sweep starts from.
    let e = 0;
    let s = 0;
    for (let i = 0; i < n * n; i++) {
      e += this.east[i]!;
      s += this.south[i]!;
    }
    this.sweep(this.fetch, e >= 0, s >= 0, false, FETCH_OPEN_M, FIELD_CELL_M, 0, FETCH_OPEN_M);
  }

  private sweepSwell(input: SeaFieldInput): void {
    const r = (input.swellFromDeg * Math.PI) / 180;
    this.swellX = -Math.sin(r);
    this.swellZ = Math.cos(r);
    this.sweep(this.shelter, this.swellX >= 0, this.swellZ >= 0, true, 1, FIELD_CELL_M / SWELL_RECOVER_M, SWELL_LEAK, 1);
  }

  private compose(input: SeaFieldInput): void {
    const n = FIELD_N;
    const cam = Math.max(input.windMs, 0.5);
    const eSwell = input.swellHsM * input.swellHsM;
    const eWind = windSeaHs(cam) ** 2;
    const total = Math.max(eSwell + eWind, 1e-6);
    for (let i = 0; i < n * n; i++) {
      const speed = Math.hypot(this.east[i]!, this.south[i]!);
      const grow = fetchGrowth(this.fetch[i]!);
      const ratio = Math.min(1.6, Math.max(0.4, speed / cam));
      const longWind = grow.long * ratio;
      const long = Math.sqrt((eSwell * this.shelter[i]! ** 2 + eWind * longWind * longWind) / total);
      const middle = Math.min(1.25, grow.middle * Math.sqrt(ratio));
      const k = speed > 0.05 ? middle / speed : 0;
      this.back[i * 4] = speed * grow.foamWind;
      this.back[i * 4 + 1] = speed > 0.05 ? this.east[i]! * k : middle;
      this.back[i * 4 + 2] = this.south[i]! * k;
      this.back[i * 4 + 3] = long;
    }
    [this.data, this.back] = [this.back, this.data];
    this.minX = this.nextMinX;
    this.minZ = this.nextMinZ;
    this.version++;
    this.row = -1;
  }

  /** One pass over the map from the upwind corner: value = value one cell upwind + `gain`, or `onLand` over land. */
  private sweep(
    out: Float32Array, eastward: boolean, southward: boolean, alongSwell: boolean,
    open: number, gain: number, onLand: number, limit: number,
  ): void {
    const n = FIELD_N;
    for (let a = 0; a < n; a++) {
      const v = southward ? a : n - 1 - a;
      for (let b = 0; b < n; b++) {
        const u = eastward ? b : n - 1 - b;
        const i = v * n + u;
        if (this.land[i]) {
          out[i] = onLand;
          continue;
        }
        const dx = alongSwell ? this.swellX : this.east[i]!;
        const dz = alongSwell ? this.swellZ : this.south[i]!;
        // Only the two neighbours already swept can be read; a wind that locally turns against the sweep takes the nearest of them.
        const wx = Math.max(0, eastward ? dx : -dx);
        const wz = Math.max(0, southward ? dz : -dz);
        const m = Math.max(wx, wz, 1e-3);
        const iu = eastward ? u - 1 : u + 1;
        const iv = southward ? v - 1 : v + 1;
        const get = (uu: number, vv: number) => (uu < 0 || vv < 0 || uu >= n || vv >= n ? open : out[vv * n + uu]!);
        // One step along the larger axis, blended between the straight and the diagonal neighbour.
        const t = Math.min(wx, wz) / m;
        const straight = wx >= wz ? get(iu, v) : get(u, iv);
        const up = straight * (1 - t) + get(iu, iv) * t;
        out[i] = Math.min(limit, up + gain * Math.hypot(1, t));
      }
    }
  }
}

/** Share of the whitecaps' foam that the wind has drawn out into long streaks: none below force 6, about half of it in a strong gale. */
export function streakShare(windMs: number): number {
  const t = Math.min(1, Math.max(0, (windMs - 13) / 10));
  return 0.55 * t * t * (3 - 2 * t);
}

/** Beaufort force of a wind speed (m/s), with fractions, by the usual law v = 0.836 B^1.5. */
export const beaufortOf = (windMs: number): number => Math.min(12, Math.pow(Math.max(windMs, 0) / 0.836, 2 / 3));

const SEA_WORDS = ['Calm sea', 'Ripples', 'Small wavelets', 'Scattered whitecaps', 'Frequent whitecaps', 'Many whitecaps', 'White foam crests, some spray',
  'Foam blown in streaks', 'Long foam streaks, spindrift', 'Dense foam streaks, spray', 'Sea white with foam', 'Foam patches cover the sea', 'Air filled with foam and spray'];

/** What the sea looks like at a wind speed, in the words of the Beaufort scale. */
export const describeSea = (windMs: number): string => SEA_WORDS[Math.round(beaufortOf(windMs))]!;

/** Foam cover at a wind compared with another (how much the camera's foam is turned up or down elsewhere on the map). */
export const foamRatio = (windMs: number, camMs: number): number => foamCoverage(windMs) / Math.max(foamCoverage(camMs), 1e-5);
