// The maths of the FFT sea (Tessendorf's method). No graphics code here, so it can be tested; the graphics-card passes in
// oceanFft.ts do the same sums on the GPU and tools/check-fft.mjs checks that the two agree.
//
// The idea: a real sea is the sum of a huge number of small waves with random phases. Instead of adding up a few dozen sine waves
// per pixel (which looks regular, because a few dozen waves line up into obvious crest trains), we make one wave for EVERY point
// of a frequency grid, give each a random phase and an amplitude from the sea's energy spectrum, and let a fast Fourier transform
// add them all up at once into a picture of the water surface. That picture repeats every `tileM` metres, so three of them at
// different scales (a "cascade") are laid over each other: one for the long waves, one for the middle ones, one for the ripples.
// Their repeat lengths do not line up, so no pattern shows.
//
// Conventions (same as the rest of the sim): x east, z south (three.js axes). A wave with wave vector k travels along +k.
// The surface height is h(x, t) = sum over k of [ a(k) e^{i(k.x - w t)} + conj(a(-k)) e^{i(k.x + w t)} ], w = sqrt(g |k|).

import { FOAM_SOFT, GRAVITY, foamCoverage, foamVisible, travelDirection, type SeaState } from './oceanSpectrum';

export type FftQuality = 'low' | 'medium' | 'high';

/** Grid size and the repeat length (metres) of each cascade, longest waves first. Each tile is 8x the one before. */
export const FFT_LAYOUT: Record<FftQuality, { n: number; tiles: number[] }> = {
  low: { n: 128, tiles: [1000, 80] },
  medium: { n: 128, tiles: [1200, 150, 19] },
  high: { n: 256, tiles: [1600, 200, 25] },
};
/** A cascade only keeps waves that span at least this many grid cells, so a wave is always drawn with enough samples to be smooth. */
export const CELLS_PER_WAVE = 8;
/** Waves are tuned to repeat every this many seconds exactly, so the time can wrap without a jump. */
export const LOOP_S = 600;
export const LOOP_W0 = (2 * Math.PI) / LOOP_S;
/**
 * Foam made by the Jacobian test lingers after the crest has gone on: the visible average is this many times the fresh part. In a light wind
 * the breaking crests are few and each leaves its own patch; in a storm new foam mostly lands on old, so the gain is smaller. (Fitted to the
 * CPU copy of the sea at forces 4 to 10.)
 */
export const foamPersistGain = (windMs: number): number => 1 + 2.2 * Math.exp(-Math.max(windMs, 0) / 12);
/** Seconds a patch of foam takes to fade to a third of its strength. */
export const FOAM_DECAY_S = 3.5;

/**
 * A wave breaks along a stretch of its crest, not at a point. So the squeeze that decides where foam starts is averaged along the crests, across the
 * wind, over about this many metres either way (more in a stronger wind, whose crests are longer); without it short crossing waves make round dots of foam. Done on the spectrum, so it costs nothing.
 */
export const crestGatherM = (windMs: number): number => Math.min(12, Math.max(2, windMs * 0.85 - 1));
/**
 * It is averaged a little along the wind too. That takes out the shortest waves, which are slow and die at once, so that the foam starts on the
 * longer ones and is seen to run downwind with them.
 */
export const waveGatherM = (windMs: number): number => Math.min(2.5, windMs * 0.11);

/** Foam is only made by cascades whose tile is at least this long: a small tile would repeat its foam blobs in an obvious lattice. */
export const FOAM_MIN_TILE_M = 120;

export interface CascadeLayout {
  n: number;
  tileM: number;
  /** Does this cascade make foam? */
  foam: boolean;
  /** Bins with wave number in [kLo, kHi) belong to this cascade. */
  kLo: number;
  kHi: number;
  seed: number;
}

export function cascadeLayouts(quality: FftQuality): CascadeLayout[] {
  const { n, tiles } = FFT_LAYOUT[quality];
  const cut = (i: number) => (2 * Math.PI * n) / (CELLS_PER_WAVE * tiles[i]!);
  return tiles.map((tileM, i) => ({ n, tileM, foam: tileM >= FOAM_MIN_TILE_M, kLo: i === 0 ? 0 : cut(i - 1), kHi: cut(i), seed: 101 + 77 * i }));
}

/** ln Gamma(x), Lanczos approximation (needed for the direction spread's normalisation). */
export function lnGamma(x: number): number {
  const g = 7;
  const c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lnGamma(1 - x);
  const xm = x - 1;
  let a = c[0]!;
  const t = xm + g + 0.5;
  for (let i = 1; i < g + 2; i++) a += c[i]! / (xm + i);
  return 0.5 * Math.log(2 * Math.PI) + (xm + 0.5) * Math.log(t) - t + Math.log(a);
}

/** Integral of ((1 + cos a) / 2)^s over a = -pi..pi, so that dividing by it gives a direction spread that adds up to 1. */
export function spreadNorm(s: number): number {
  return 2 * Math.sqrt(Math.PI) * Math.exp(lnGamma(s + 0.5) - lnGamma(s + 1));
}

/**
 * The sea's energy spectrum: how much wave energy there is at each wave number and direction. A wind sea (JONSWAP shape: peak set by
 * the wind speed, a steep tail of short waves, spread around the wind direction) plus a swell (a narrow band of long waves from a
 * different direction). `density` gives the energy of waves travelling along +k.
 */
export class SeaSpectrum {
  readonly wp: number;
  private readonly scaleWind: number;
  private readonly swellW: number;
  private readonly swellSigma: number;
  private readonly swellM0: number;
  /** The way the wind blows, three.js x and z. */
  readonly wind: [number, number];
  readonly windMs: number;
  private readonly swellDir: [number, number];

  constructor(readonly state: SeaState) {
    const u = Math.max(state.windMs, 0.5);
    this.wp = (0.877 * GRAVITY) / u;
    this.windMs = u;
    this.wind = travelDirection(state.windFromDeg);
    this.swellDir = travelDirection(state.swellFromDeg);
    this.swellW = (2 * Math.PI) / Math.max(state.swellPeriodS, 4);
    this.swellSigma = 0.1 * this.swellW;
    this.swellM0 = state.swellHsM > 0.01 ? (state.swellHsM / 4) ** 2 : 0;
    // Scale the wind-sea shape so its energy gives the usual wave height for this wind (a little under fully developed).
    const hsTarget = 0.0246 * u * u * 0.85;
    const lo = 0.35 * this.wp;
    const hi = 120;
    const steps = 6000;
    let m0 = 0;
    for (let i = 0; i < steps; i++) {
      const w = lo * Math.pow(hi / lo, (i + 0.5) / steps);
      m0 += this.windShape(w) * w * (Math.log(hi / lo) / steps);
    }
    this.scaleWind = (hsTarget / 4) ** 2 / Math.max(m0, 1e-30);
  }

  private windShape(w: number): number {
    const wp = this.wp;
    const sigma = w <= wp ? 0.07 : 0.09;
    const r = Math.exp(-((w - wp) ** 2) / (2 * sigma * sigma * wp * wp));
    return Math.pow(w, -5) * Math.exp(-1.25 * Math.pow(wp / w, 4)) * Math.pow(2.2, r);
  }

  /** Wind-sea energy per unit angular frequency (m^2 s). */
  windOmega(w: number): number {
    return w > 0 ? this.scaleWind * this.windShape(w) : 0;
  }

  /** Swell energy per unit angular frequency. */
  swellOmega(w: number): number {
    if (this.swellM0 <= 0) return 0;
    const z = (w - this.swellW) / this.swellSigma;
    return (this.swellM0 / (this.swellSigma * Math.sqrt(2 * Math.PI))) * Math.exp(-0.5 * z * z);
  }

  /** Total energy per unit angular frequency, all directions. */
  omegaSpectrum(w: number): number {
    return this.windOmega(w) + this.swellOmega(w);
  }

  /** Spread of the wind sea: tight round the peak, broader for the short waves. */
  windSpread(w: number): number {
    const r = w / this.wp;
    return r >= 1 ? Math.max(1.5, 7 * Math.pow(r, -1.6)) : Math.min(40, 7 * Math.pow(r, 5));
  }
  static readonly SWELL_SPREAD = 45;

  /** Energy density (m^2 per (rad/m)^2) of the waves with wave vector (kx, kz), travelling along it. */
  density(kx: number, kz: number): number {
    const kl = Math.hypot(kx, kz);
    if (kl < 1e-9) return 0;
    const w = Math.sqrt(GRAVITY * kl);
    const cosW = (kx * this.wind[0] + kz * this.wind[1]) / kl;
    const cosS = (kx * this.swellDir[0] + kz * this.swellDir[1]) / kl;
    const sw = this.windSpread(w);
    const dW = Math.pow(Math.max((1 + cosW) / 2, 0), sw) / spreadNorm(sw);
    let e = this.windOmega(w) * dW;
    if (this.swellM0 > 0) {
      const ss = SeaSpectrum.SWELL_SPREAD;
      e += this.swellOmega(w) * (Math.pow(Math.max((1 + cosS) / 2, 0), ss) / spreadNorm(ss));
    }
    // d omega / d k = g / (2 omega); the 2D density per unit area of k-space divides by k.
    return (e * (GRAVITY / (2 * w))) / kl;
  }

  /** Slope variance (both axes together) of all waves with wave number above kc: what a pixel too far away to see them still feels. */
  slopeTail(kc: number): number {
    const wc = Math.sqrt(GRAVITY * kc);
    const wMax = 32;
    if (wc >= wMax) return 0;
    const steps = 160;
    let sum = 0;
    for (let i = 0; i < steps; i++) {
      const w = wc * Math.pow(wMax / wc, (i + 0.5) / steps);
      sum += Math.pow(w, 4) * this.omegaSpectrum(w) * w * (Math.log(wMax / wc) / steps);
    }
    return sum / (GRAVITY * GRAVITY);
  }
}

/** Table of slopeTail at wave numbers 2^(-8 + i/4), i = 0..63, for the shader to look up. */
export const TAIL_STEPS = 64;
export function slopeTailTable(spec: SeaSpectrum): Float32Array {
  const out = new Float32Array(TAIL_STEPS);
  for (let i = 0; i < TAIL_STEPS; i++) out[i] = spec.slopeTail(Math.pow(2, -8 + i / 4));
  return out;
}

/** A repeatable random number generator (mulberry32). */
export function makeRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(rnd: () => number): [number, number] {
  const r = Math.sqrt(-2 * Math.log(Math.max(rnd(), 1e-12)));
  const a = 2 * Math.PI * rnd();
  return [r * Math.cos(a), r * Math.sin(a)];
}

export interface CascadeData {
  layout: CascadeLayout;
  /** n x n texels of (a(k).re, a(k).im, conj(a(-k)).re, conj(a(-k)).im), in the natural FFT order (index n >= N/2 means n - N). */
  h0: Float32Array;
  /** Height variance (m^2) the cascade carries. */
  variance: number;
  /** Slope variance (both axes) it carries. */
  slopeVariance: number;
  /** Covariance of the three horizontal-displacement slopes (Dxx, Dzz, Dxz) in that order: [xx, zz, xz, xx-zz, xx-xz, zz-xz]. */
  cov: Float64Array;
  /** For foam: the squeeze of wave (kx, kz) is multiplied by gain * exp(-(kx * x + kz * z)^2 - (along * (kx * z - kz * x))^2). The gain gives back the strength that averaging takes. */
  gather: { x: number; z: number; gain: number; along: number };
}

const gathered = (g: CascadeData['gather'], kx: number, kz: number): number => g.gain * Math.exp(-((kx * g.x + kz * g.z) ** 2) - (g.along * (kx * g.z - kz * g.x)) ** 2);

/** Wave numbers of bin (u, v) of an n x n grid with tile length L. */
export function binK(u: number, v: number, n: number, tileM: number): [number, number] {
  const iu = u < n / 2 ? u : u - n;
  const iv = v < n / 2 ? v : v - n;
  const dk = (2 * Math.PI) / tileM;
  return [iu * dk, iv * dk];
}

/** Draws the random starting waves of one cascade. The Nyquist row and column are left empty so the result is real. */
export function buildCascade(spec: SeaSpectrum, layout: CascadeLayout): CascadeData {
  const { n, tileM } = layout;
  const rnd = makeRandom(layout.seed);
  const dk = (2 * Math.PI) / tileM;
  const re = new Float64Array(n * n);
  const im = new Float64Array(n * n);
  const dens = new Float64Array(n * n);
  // Waves shorter than kHi belong to the next cascade, so only the bins within this many steps of the centre hold anything.
  const reach = Math.min(n / 2, Math.ceil(layout.kHi / dk));
  const outside = (i: number) => i > reach && i < n - reach;
  for (let v = 0; v < n; v++) {
    if (outside(v)) continue;
    for (let u = 0; u < n; u++) {
      if (outside(u)) continue;
      if (u === n / 2 || v === n / 2) continue;
      const [kx, kz] = binK(u, v, n, tileM);
      const kl = Math.hypot(kx, kz);
      if (kl < layout.kLo || kl >= layout.kHi || kl === 0) continue;
      const g = spec.density(kx, kz);
      dens[v * n + u] = g;
      const sigma = 0.5 * dk * Math.sqrt(g); // <|a|^2> = G dk^2 / 2, split over two real Gaussians
      const [xr, xi] = gaussian(rnd);
      re[v * n + u] = xr * sigma;
      im[v * n + u] = xi * sigma;
    }
  }
  const h0 = new Float32Array(new ArrayBuffer(n * n * 4 * 4));
  const cov = new Float64Array(6);
  const across = layout.foam ? crestGatherM(spec.windMs) / Math.SQRT2 : 0;
  const gather = { x: -spec.wind[1] * across, z: spec.wind[0] * across, gain: 1, along: waveGatherM(spec.windMs) / crestGatherM(spec.windMs) };
  let gatheredVariance = 0;
  let variance = 0;
  let slopeVariance = 0;
  for (let v = 0; v < n; v++) {
    if (outside(v)) continue;
    for (let u = 0; u < n; u++) {
      if (outside(u)) continue;
      const i = v * n + u;
      const m = ((n - v) % n) * n + ((n - u) % n); // the bin of -k
      h0[i * 4] = re[i]!;
      h0[i * 4 + 1] = im[i]!;
      h0[i * 4 + 2] = re[m]!;
      h0[i * 4 + 3] = -im[m]!;
      const e = 0.5 * (dens[i]! + dens[m]!) * dk * dk; // <|h(k)|^2>
      if (e === 0) continue;
      const [kx, kz] = binK(u, v, n, tileM);
      const kl2 = kx * kx + kz * kz;
      const kl = Math.sqrt(kl2);
      variance += e;
      slopeVariance += kl2 * e;
      const part = gathered(gather, kx, kz);
      gatheredVariance += kl2 * e * part * part;
      const dxx = (part * kx * kx) / kl;
      const dzz = (part * kz * kz) / kl;
      const dxz = (part * kx * kz) / kl;
      cov[0]! += dxx * dxx * e;
      cov[1]! += dzz * dzz * e;
      cov[2]! += dxz * dxz * e;
      cov[3]! += dxx * dzz * e;
      cov[4]! += dxx * dxz * e;
      cov[5]! += dzz * dxz * e;
    }
  }
  if (gatheredVariance > 0) gather.gain = Math.sqrt(slopeVariance / gatheredVariance);
  for (let i = 0; i < 6; i++) cov[i]! *= gather.gain ** 2;
  return { layout, h0, variance, slopeVariance, cov, gather };
}

/** Time-quantised angular frequency: the same rounding the GPU does, so every wave repeats exactly every LOOP_S seconds. */
export function loopOmega(kl: number): number {
  return Math.max(1, Math.round(Math.sqrt(GRAVITY * kl) / LOOP_W0)) * LOOP_W0;
}

// --- A slow, plain reference of what the graphics card does, used by the tests and by tools/check-fft.mjs ---------------------

export interface Complex2D {
  re: Float64Array;
  im: Float64Array;
}

/** One radix-2 Stockham stage along x or z: the same index formulas as the shader. `sign` +1 is the inverse transform. */
function stockhamStage(src: Complex2D, dst: Complex2D, n: number, ns: number, horizontal: boolean, sign: number): void {
  for (let line = 0; line < n; line++) {
    for (let p = 0; p < n; p++) {
      const g = Math.floor(p / (2 * ns));
      const r = p - g * 2 * ns;
      const k = r % ns;
      const hi = r >= ns;
      const j = g * ns + k;
      const ia = horizontal ? line * n + j : j * n + line;
      const ib = horizontal ? line * n + j + n / 2 : (j + n / 2) * n + line;
      const ang = (sign * 2 * Math.PI * k) / (2 * ns);
      const wr = Math.cos(ang);
      const wi = Math.sin(ang);
      const br = src.re[ib]! * wr - src.im[ib]! * wi;
      const bi = src.re[ib]! * wi + src.im[ib]! * wr;
      const o = horizontal ? line * n + p : p * n + line;
      dst.re[o] = hi ? src.re[ia]! - br : src.re[ia]! + br;
      dst.im[o] = hi ? src.im[ia]! - bi : src.im[ia]! + bi;
    }
  }
}

/** Unnormalised 2D inverse FFT: out(x) = sum_k in(k) e^{+i k x}. n must be a power of two. */
export function ifft2(input: Complex2D, n: number): Complex2D {
  let a: Complex2D = { re: Float64Array.from(input.re), im: Float64Array.from(input.im) };
  let b: Complex2D = { re: new Float64Array(n * n), im: new Float64Array(n * n) };
  for (const horizontal of [true, false]) {
    for (let ns = 1; ns < n; ns *= 2) {
      stockhamStage(a, b, n, ns, horizontal, 1);
      [a, b] = [b, a];
    }
  }
  return a;
}

export interface CascadeFields {
  n: number;
  h: Float64Array;
  sx: Float64Array;
  sz: Float64Array;
  dxx: Float64Array;
  dzz: Float64Array;
  dxz: Float64Array;
}

/** The surface of one cascade at time t, computed the slow way (what the three FFTs per cascade give on the GPU). */
export function cascadeFields(c: CascadeData, timeS: number): CascadeFields {
  const { n, tileM } = c.layout;
  const z0: Complex2D = { re: new Float64Array(n * n), im: new Float64Array(n * n) };
  const z1: Complex2D = { re: new Float64Array(n * n), im: new Float64Array(n * n) };
  const z2: Complex2D = { re: new Float64Array(n * n), im: new Float64Array(n * n) };
  const t = timeS % LOOP_S;
  for (let v = 0; v < n; v++) {
    for (let u = 0; u < n; u++) {
      const i = v * n + u;
      const [kx, kz] = binK(u, v, n, tileM);
      const kl = Math.hypot(kx, kz);
      if (kl === 0 || u === n / 2 || v === n / 2) continue;
      const ph = loopOmega(kl) * t;
      const cs = Math.cos(ph);
      const sn = Math.sin(ph);
      const ar = c.h0[i * 4]!;
      const ai = c.h0[i * 4 + 1]!;
      const br = c.h0[i * 4 + 2]!;
      const bi = c.h0[i * 4 + 3]!;
      // h(k, t) = a e^{-i w t} + conj(a(-k)) e^{+i w t}
      const hr = ar * cs + ai * sn + (br * cs - bi * sn);
      const hi = ai * cs - ar * sn + (br * sn + bi * cs);
      // z0 = h + i sx = (1 - kx) h ; z1 = sz + i Dxx = i (kz - kx^2/k) h ; z2 = Dzz + i Dxz = (-kz^2/k - i kx kz/k) h
      const m0 = 1 - kx;
      z0.re[i] = m0 * hr;
      z0.im[i] = m0 * hi;
      const part = gathered(c.gather, kx, kz);
      const m1 = kz - (part * kx * kx) / kl;
      z1.re[i] = -m1 * hi;
      z1.im[i] = m1 * hr;
      const a2 = -(part * kz * kz) / kl;
      const b2 = -(part * kx * kz) / kl;
      z2.re[i] = a2 * hr - b2 * hi;
      z2.im[i] = a2 * hi + b2 * hr;
    }
  }
  const f0 = ifft2(z0, n);
  const f1 = ifft2(z1, n);
  const f2 = ifft2(z2, n);
  return { n, h: f0.re, sx: f0.im, sz: f1.re, dxx: f1.im, dzz: f2.re, dxz: f2.im };
}

/** Jacobian of the horizontal squeeze at a point, from the displacement derivatives. 1 = untouched, 0 or less = a breaking crest. */
export function jacobian(dxx: number, dzz: number, dxz: number, chop: number): number {
  return (1 + chop * dxx) * (1 + chop * dzz) - chop * chop * dxz * dxz;
}

function smooth(a: number, b: number, x: number): number {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
}

/** Cholesky factor of the 3x3 covariance of (Dxx, Dzz, Dxz). */
function cholesky3(cov: Float64Array): number[] {
  const [xx, zz, xz, xxzz, xxxz, zzxz] = [cov[0]!, cov[1]!, cov[2]!, cov[3]!, cov[4]!, cov[5]!];
  const l00 = Math.sqrt(Math.max(xx, 1e-18));
  const l10 = xxzz / l00;
  const l11 = Math.sqrt(Math.max(zz - l10 * l10, 1e-18));
  const l20 = xxxz / l00;
  const l21 = (zzxz - l20 * l10) / l11;
  const l22 = Math.sqrt(Math.max(xz - l20 * l20 - l21 * l21, 1e-18));
  return [l00, l10, l11, l20, l21, l22];
}

/**
 * The Jacobian threshold at which the visible foam covers the share of sea the wind should whiten. Samples the displacement
 * slopes of every cascade (Gaussian, from their spectra), applies the same foam rule as the shader, and bisects.
 */
export function calibrateFftFoam(cascades: readonly CascadeData[], chop: number, windMs: number, draws = 6000): { threshold: number; target: number } {
  const target = foamCoverage(windMs) / foamPersistGain(windMs);
  cascades = cascades.filter((c) => c.layout.foam);
  if (target < 1e-4 || cascades.length === 0) return { threshold: -1, target: 0 };
  const rnd = makeRandom(4242);
  const chol = cascades.map((c) => cholesky3(c.cov));
  const jac: Float32Array[] = cascades.map(() => new Float32Array(draws));
  for (let c = 0; c < cascades.length; c++) {
    const [l00, l10, l11, l20, l21, l22] = chol[c]! as [number, number, number, number, number, number];
    for (let i = 0; i < draws; i++) {
      const [a, b] = gaussian(rnd);
      const [d] = gaussian(rnd);
      const x = l00 * a;
      const z = l10 * a + l11 * b;
      const q = l20 * a + l21 * b + l22 * d;
      jac[c]![i] = jacobian(x, z, q, chop);
    }
  }
  let lo = -1;
  let hi = 1.6;
  for (let iter = 0; iter < 30; iter++) {
    const mid = (lo + hi) / 2;
    let mean = 0;
    for (let i = 0; i < draws; i++) {
      let s = 0;
      for (let c = 0; c < cascades.length; c++) s = Math.max(s, 1 - smooth(mid - FOAM_SOFT, mid + FOAM_SOFT, jac[c]![i]!));
      mean += foamVisible(s);
    }
    mean /= draws;
    if (mean < target) lo = mid;
    else hi = mid;
  }
  return { threshold: (lo + hi) / 2, target };
}
