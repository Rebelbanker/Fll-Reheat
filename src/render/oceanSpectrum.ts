// The sea state: a table of waves for the ocean shader. No graphics code here, so it can be tested.
//
// How the sea is made. Real sea is a sum of very many small waves going in slightly different directions. We use a few dozen:
// - a WIND SEA: waves the local wind is raising now. Their energy follows the Pierson-Moskowitz / JONSWAP shape (peak period set by
//   the wind speed, long waves carrying most of the energy, a tail of short steep ones), and they spread around the wind direction.
// - a SWELL: long, smooth, regular waves from a distant storm, nearly always present in the North Atlantic, arriving from a
//   different direction than the wind. The mix of the two (a "cross sea") is what makes real water look busy.
// Each wave is one number set: direction, wavelength, height, speed. Deep-water speed follows from wavelength (longer = faster).
//
// Whitecaps come from the same table. Where several steep waves pile up, the water surface is squeezed together horizontally
// (the "Jacobian" drops below 1). Where it is squeezed below a threshold the crest breaks and foams. The threshold is chosen
// per sea state so that the share of sea surface covered by foam matches what is observed at that wind speed (Monahan's law:
// about 3.8e-6 x wind^3.41 for the active breaking, here scaled up to include the foam left behind). The shader does the
// same sums per pixel; `foamAt` below is the same formula for tests.

export const GRAVITY = 9.81;
export const MAX_WAVES = 64;

export interface SeaState {
  /** Wind speed 10 m above the sea, m/s. */
  windMs: number;
  /** Compass bearing the wind blows FROM, degrees (0 = north, 90 = east). */
  windFromDeg: number;
  /** Significant height of the swell, metres (0 = none). */
  swellHsM: number;
  /** Swell period, seconds (about 8 to 16 in the North Atlantic). */
  swellPeriodS: number;
  /** Compass bearing the swell comes FROM, degrees. */
  swellFromDeg: number;
}

/** Beaufort number -> middle of its wind-speed range in m/s (Bf 0 is calm, Bf 12 is hurricane). */
export const BEAUFORT_MS = [0.1, 1.0, 2.4, 4.4, 6.7, 9.3, 12.5, 15.5, 19.0, 23.0, 27.5, 32.0, 36.0];

export interface SeaStateOptions {
  /** Angular offset of swell relative to local wind direction in degrees (default -35°). */
  swellOffsetDeg?: number;
  /** Minimum baseline ocean swell height in metres (default 0.7 m North Atlantic; 0 for enclosed seas). */
  minSwellHsM?: number;
  /** Multiplier on swell height (default 1.0; < 0.4 for sheltered seas like Persian Gulf / Baltic). */
  swellScale?: number;
}

/**
 * Derive a sea state for a given wind force and prevailing wind bearing (default 250° WSW North Atlantic).
 * Sheltered theaters can pass `opts` (e.g. `minSwellHsM: 0, swellScale: 0.35`) to avoid open-ocean Atlantic swell.
 */
export function seaStateFromBeaufort(beaufort: number, windFromDeg = 250, opts?: SeaStateOptions): SeaState {
  const bf = Math.max(0, Math.min(12, beaufort));
  const lo = Math.floor(bf);
  const hi = Math.min(12, lo + 1);
  const windMs = BEAUFORT_MS[lo]! + (BEAUFORT_MS[hi]! - BEAUFORT_MS[lo]!) * (bf - lo);
  const minSwell = opts?.minSwellHsM ?? 0.7;
  const swellScale = opts?.swellScale ?? 1.0;
  const swellOffset = opts?.swellOffsetDeg ?? -35;
  return {
    windMs,
    windFromDeg,
    swellHsM: Math.min(6, (minSwell + 0.28 * bf) * swellScale),
    swellPeriodS: 9 + Math.min(5, bf * 0.5),
    swellFromDeg: windFromDeg + swellOffset,
  };
}

/** Monahan's law for whitecaps, share = FOAM_LAW x wind^FOAM_POWER, and the most foam a sea is given. */
export const FOAM_LAW = 3.84e-6;
export const FOAM_POWER = 3.41;
export const FOAM_COVER_MAX = 0.5;

/** Share of the sea surface covered by foam (fresh whitecaps plus the foam they leave behind) at a wind speed. */
export function foamCoverage(windMs: number): number {
  return Math.min(FOAM_COVER_MAX, 1.6 * FOAM_LAW * Math.pow(Math.max(windMs, 0), FOAM_POWER));
}

/** Foam left behind a breaking crest: how long ago a crest may have passed, and how much foam is still there. */
export const FOAM_TRAIL_S = [0, 0.9, 1.8] as const;
export const FOAM_TRAIL_WEIGHT = [1, 0.6, 0.35] as const;
/** Half-width of the foam edge, in Jacobian units. */
export const FOAM_SOFT = 0.16;
/** Foam strength is multiplied by this before it is drawn, so patches fill in instead of showing only their rims. */
export const FOAM_BOOST = 2;

export interface WaveTable {
  count: number;
  /** Direction the wave travels, in three.js axes (x east, z south), unit length. */
  dirX: Float64Array;
  dirZ: Float64Array;
  /** Wave number 2 pi / wavelength, rad per metre. */
  k: Float64Array;
  /** Amplitude (half the crest-to-trough height), metres. */
  amp: Float64Array;
  /** Angular frequency, rad per second (deep water: sqrt(g k)). */
  omega: Float64Array;
  /** Starting phase, rad. */
  phase: Float64Array;
  /** tail[i] = slope variance (both axes together) of the waves i, i+1, ... (the ones a pixel too far away can no longer resolve). */
  tail: Float64Array;
  /** How strongly horizontal squeezing builds on a crest (1 = physical). */
  chop: number;
  /** Foam appears where the Jacobian falls below this. Very low (-1) means no foam. */
  foamThreshold: number;
  /** Target share of surface covered by foam. */
  foamTarget: number;
  /** Significant wave height of the whole sea (wind sea and swell together), metres. */
  hs: number;
  /** Slope variance of the resolved waves (x and z together). */
  mss: number;
  state: SeaState;
}

/** Unit vector (three.js x east, z south) of the direction a wave travels when it comes FROM `fromDeg` (compass bearing). */
export function travelDirection(fromDeg: number): [number, number] {
  const r = (fromDeg * Math.PI) / 180;
  // From bearing B the wave moves towards B + 180: east = -sin B, north = -cos B, and three's z is south = +cos B.
  return [-Math.sin(r), Math.cos(r)];
}

/** A repeatable stand-in for a random number: the n-th value of a low-discrepancy sequence, so every run gets the same sea. */
function seq(n: number, seed: number): number {
  const phi = 0.6180339887498949;
  return (n * phi + seed * 0.7548776662466927) % 1;
}

/** Inverse of the cumulative direction spread cos^(2s)(a/2): the angle offset (rad, -pi..pi) at which a fraction u of waves lie below. */
function spreadAngle(u: number, s: number): number {
  const steps = 720;
  let total = 0;
  const cdf = new Float64Array(steps + 1);
  for (let i = 0; i < steps; i++) {
    const a = -Math.PI + ((i + 0.5) / steps) * 2 * Math.PI;
    total += Math.pow(Math.max(Math.cos(a / 2), 0), 2 * s);
    cdf[i + 1] = total;
  }
  const target = u * total;
  let lo = 0;
  let hi = steps;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cdf[mid]! < target) lo = mid;
    else hi = mid;
  }
  const f = (target - cdf[lo]!) / Math.max(cdf[hi]! - cdf[lo]!, 1e-12);
  return -Math.PI + ((lo + f) / steps) * 2 * Math.PI;
}

interface Raw {
  dirX: number;
  dirZ: number;
  k: number;
  amp: number;
  phase: number;
}

/** Waves of the wind sea: log-spaced frequencies sampled from a JONSWAP shape, each with a direction drawn from the spreading law. */
function windSea(state: SeaState, count: number): Raw[] {
  const u = Math.max(state.windMs, 0.5);
  const wp = (0.877 * GRAVITY) / u; // Pierson-Moskowitz peak frequency
  const hsTarget = 0.0246 * u * u * 0.85; // a little under fully developed
  const lo = 0.7 * wp;
  const hi = Math.max(11, lo * 4);
  const gamma = 2.2;
  const shape = (w: number): number => {
    const sigma = w <= wp ? 0.07 : 0.09;
    const r = Math.exp(-((w - wp) ** 2) / (2 * sigma * sigma * wp * wp));
    return Math.pow(w, -5) * Math.exp(-1.25 * Math.pow(wp / w, 4)) * Math.pow(gamma, r);
  };
  // Scale the shape so that its total energy gives the target wave height (Hs = 4 sqrt(m0)).
  const fine = 4000;
  let m0 = 0;
  for (let i = 0; i < fine; i++) {
    const w = lo * Math.pow(hi / lo, (i + 0.5) / fine);
    m0 += shape(w) * w * Math.log(hi / lo) / fine;
  }
  // Energy below `lo` is thrown away on purpose (the swell stands in for it), so the scale is set on the part we keep.
  const scale = (hsTarget / 4) ** 2 / Math.max(m0, 1e-30);
  const out: Raw[] = [];
  for (let i = 0; i < count; i++) {
    const w0 = lo * Math.pow(hi / lo, i / count);
    const w1 = lo * Math.pow(hi / lo, (i + 1) / count);
    const w = Math.sqrt(w0 * w1);
    const energy = shape(w) * scale * (w1 - w0);
    // Longer waves keep tight to the wind, short ones spread out.
    const s = Math.max(1.2, 6 * Math.pow(w / wp, -1.6));
    const offset = spreadAngle(seq(i + 1, 1), s);
    const [dx, dz] = travelDirection(state.windFromDeg);
    const base = Math.atan2(dz, dx);
    out.push({
      dirX: Math.cos(base + offset),
      dirZ: Math.sin(base + offset),
      k: (w * w) / GRAVITY,
      amp: Math.sqrt(2 * energy),
      phase: seq(i + 1, 2) * 2 * Math.PI,
    });
  }
  return out;
}

/** The swell: a handful of long waves close together in frequency and heading, sharing the swell's energy. */
function swell(state: SeaState, count: number): Raw[] {
  if (state.swellHsM <= 0.01 || count <= 0) return [];
  const w0 = (2 * Math.PI) / Math.max(state.swellPeriodS, 4);
  const [dx, dz] = travelDirection(state.swellFromDeg);
  const base = Math.atan2(dz, dx);
  const each = ((state.swellHsM / 4) ** 2) / count; // variance of one component
  const out: Raw[] = [];
  for (let i = 0; i < count; i++) {
    const w = w0 * (0.88 + (0.24 * (i + 0.5)) / count);
    const offset = (seq(i + 1, 3) - 0.5) * 0.35;
    out.push({
      dirX: Math.cos(base + offset),
      dirZ: Math.sin(base + offset),
      k: (w * w) / GRAVITY,
      amp: Math.sqrt(2 * each),
      phase: seq(i + 1, 4) * 2 * Math.PI,
    });
  }
  return out;
}

export function buildWaveTable(state: SeaState, count = 56): WaveTable {
  const n = Math.max(8, Math.min(MAX_WAVES, count));
  const nSwell = Math.min(8, Math.round(n * 0.14));
  const raw = [...swell(state, nSwell), ...windSea(state, n - nSwell)];
  raw.sort((a, b) => a.k - b.k); // longest wave first: the shader stops at the first wave too short to resolve
  const table: WaveTable = {
    count: raw.length,
    dirX: new Float64Array(raw.length),
    dirZ: new Float64Array(raw.length),
    k: new Float64Array(raw.length),
    amp: new Float64Array(raw.length),
    omega: new Float64Array(raw.length),
    phase: new Float64Array(raw.length),
    tail: new Float64Array(raw.length + 1),
    chop: 1,
    foamThreshold: -1,
    foamTarget: foamCoverage(state.windMs),
    hs: 0,
    mss: 0,
    state,
  };
  let variance = 0;
  raw.forEach((w, i) => {
    table.dirX[i] = w.dirX;
    table.dirZ[i] = w.dirZ;
    table.k[i] = w.k;
    table.amp[i] = w.amp;
    table.omega[i] = Math.sqrt(GRAVITY * w.k);
    table.phase[i] = w.phase;
    variance += (w.amp * w.amp) / 2;
    table.mss += (w.amp * w.k) ** 2 / 2;
  });
  table.hs = 4 * Math.sqrt(variance);
  for (let i = raw.length - 1; i >= 0; i--) table.tail[i] = table.tail[i + 1]! + (table.amp[i]! * table.k[i]!) ** 2 / 2;
  table.foamThreshold = calibrateFoam(table);
  return table;
}

export interface WaveSample {
  /** Surface height, metres. */
  h: number;
  /** Surface slope, d height / d x and d height / d z. */
  sx: number;
  sz: number;
  /** Jacobian of the horizontal squeeze now and at each earlier moment of FOAM_TRAIL_S (1 = untouched, 0 or less = a breaking crest). */
  jacobian: [number, number, number];
}

/** What the shader computes per pixel, for one point of water at time t (all waves, no distance cut-off). */
export function waveField(table: WaveTable, x: number, z: number, t: number): WaveSample {
  let h = 0;
  let sx = 0;
  let sz = 0;
  const axx = [0, 0, 0];
  const azz = [0, 0, 0];
  const axz = [0, 0, 0];
  for (let i = 0; i < table.count; i++) {
    const dx = table.dirX[i]!;
    const dz = table.dirZ[i]!;
    const k = table.k[i]!;
    const a = table.amp[i]!;
    const w = table.omega[i]!;
    const theta = k * (dx * x + dz * z) + table.phase[i]! - w * t;
    const s = Math.sin(theta);
    const c = Math.cos(theta);
    h += a * c;
    sx -= a * k * dx * s;
    sz -= a * k * dz * s;
    const q = a * k * table.chop;
    for (let m = 0; m < 3; m++) {
      const dt = FOAM_TRAIL_S[m]!;
      // The same wave dt seconds earlier: its phase was larger by omega dt.
      const cm = c * Math.cos(w * dt) - s * Math.sin(w * dt);
      axx[m] = axx[m]! + q * cm * dx * dx;
      azz[m] = azz[m]! + q * cm * dz * dz;
      axz[m] = axz[m]! + q * cm * dx * dz;
    }
  }
  const jac = (m: number) => (1 - axx[m]!) * (1 - azz[m]!) - axz[m]! * axz[m]!;
  return { h, sx, sz, jacobian: [jac(0), jac(1), jac(2)] };
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
}

/** Foam strength 0..1 from the Jacobians (the shader multiplies this by a bubble texture). */
export function foamFromJacobian(jac: readonly [number, number, number], threshold: number): number {
  let foam = 0;
  for (let m = 0; m < 3; m++) foam = Math.max(foam, FOAM_TRAIL_WEIGHT[m]! * (1 - smoothstep(threshold - FOAM_SOFT, threshold + FOAM_SOFT, jac[m]!)));
  return foam;
}

/**
 * How much of the water a foam strength covers (0..1). The shader draws it by letting the foam picture through where it is brighter than
 * 1 - strength; that picture has every brightness equally often, so on average exactly this share of the pixels turns white.
 */
export function foamVisible(strength: number): number {
  return Math.min(Math.max(strength * FOAM_BOOST, 0), 1);
}

/** How white the sea is at a point (averaged over the foam picture). */
export function foamAt(table: WaveTable, x: number, z: number, t: number): number {
  return foamVisible(foamFromJacobian(waveField(table, x, z, t).jacobian, table.foamThreshold));
}

/** Finds the Jacobian threshold at which the average visible foam over a patch of sea equals the target coverage. */
function calibrateFoam(table: WaveTable): number {
  if (table.foamTarget < 1e-4) return -1;
  const samples: Array<[number, number, number]> = [];
  let seed = 12345;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < 3000; i++) samples.push(waveField(table, rnd() * 4000, rnd() * 4000, rnd() * 900).jacobian);
  let lo = -1;
  let hi = 1.5;
  for (let iter = 0; iter < 30; iter++) {
    const mid = (lo + hi) / 2;
    let mean = 0;
    for (const j of samples) mean += foamVisible(foamFromJacobian(j, mid));
    mean /= samples.length;
    if (mean < table.foamTarget) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}
