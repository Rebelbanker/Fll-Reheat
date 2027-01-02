import type { GeoOrigin } from './geo';
import { DEG, clamp, lerp, smoothstep } from './vec';

// The big weather of the North Atlantic: lows that are born south-west of Iceland, deepen, cross the theatre and fill, with the fronts,
// air masses and winds that belong to them. Pure maths: every value is a function of a seed, a place and a time in hours, so the weather of
// a campaign carries on from one mission to the next (three hours later the same front has moved on by three hours), and the
// flight, the theatre map and the weather briefing all read the same weather.
//
// Sizes are real ones: lows 1,000 to 2,000 km across that follow each other about every 36 hours at 20 to 35 knots, warm fronts with rain
// for 250 km and high cloud for 700 km ahead, cold fronts with a narrow rain band, a clear strip and then showers. The pressure field
// gives the wind (geostrophic, slowed by curvature and by friction). High ground makes the windward side wet and the lee side dry.

export type FrontKind = 'warm' | 'cold' | 'occluded';

/** A short, violent low that the campaign's story puts in at a given hour. */
export interface PolarLowEvent {
  /** Campaign hour at which it is at its worst over the home airfield. */
  hour: number;
}

export interface SynopticModel {
  readonly seed: number;
  readonly origin: GeoOrigin;
  /** Air temperature at sea level at the home airfield in average weather, Celsius. */
  readonly meanTempC: number;
  /** High ground that shelters its lee side: centre and half-axes in theatre metres. */
  readonly highland: { x: number; y: number; ax: number; ay: number };
  readonly polarLows: readonly PolarLowEvent[];
  /** How much of the cloud and rain of the Atlantic reaches this country, 0..1: a desert behind high mountains gets little. */
  readonly moisture: number;
}

/** One low at one moment. `u` points the way it moves, `v` to the right of that. */
export interface SynopticLow {
  index: number;
  x: number;
  y: number;
  /** Movement, m/s east and north. */
  ve: number;
  vn: number;
  /** How far the centre is below its surroundings, hPa, and the size of the pressure dip, metres. */
  depthHpa: number;
  radiusM: number;
  /** 0 (young wave) to 1 (old, wound up). */
  occlusion: number;
  /** 0..1: how much cloud and rain its fronts carry. */
  strength: number;
  fronts: SynopticFront[];
}

export interface SynopticFront {
  kind: FrontKind;
  /** Theatre metres, from the centre or the triple point outwards. The front moves to the left of this direction. */
  points: Array<[number, number]>;
}

export interface SynopticSample {
  pressureHpa: number;
  /** The wind 10 m above the sea: the way the air moves, m/s east and north. */
  windE: number;
  windN: number;
  /** Air temperature at sea level, Celsius. */
  tempC: number;
  /** Low and middle cloud, rain or snow, heapedness and high cloud, 0..1 (the channels of the weather map). */
  cover: number;
  precip: number;
  puff: number;
  highCover: number;
}

export const ICELAND_HIGHLAND = { x: 200_000, y: 95_000, ax: 210_000, ay: 115_000 };
/** The Sierra Nevada, west of the Nellis ranges: weather from the Pacific rains out on it. */
export const SIERRA_HIGHLAND = { x: -330_000, y: 90_000, ax: 120_000, ay: 260_000 };
export const NORWAY_HIGHLAND = { x: -150_000, y: 60_000, ax: 120_000, ay: 260_000 };

export function makeSynopticModel(opts: {
  seed: number; origin: GeoOrigin; meanTempC?: number; highland?: SynopticModel['highland']; polarLows?: readonly PolarLowEvent[]; moisture?: number;
}): SynopticModel {
  return {
    seed: opts.seed | 0,
    origin: opts.origin,
    meanTempC: opts.meanTempC ?? 0.5,
    highland: opts.highland ?? ICELAND_HIGHLAND,
    polarLows: opts.polarLows ?? [],
    moisture: opts.moisture ?? 1,
  };
}

// ---- Random numbers and smooth noise (the same for the same seed) ----

const hash2 = (x: number, y: number, seed: number): number => {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1597334677)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

function vnoise(x: number, y: number, seed: number): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  return lerp(
    lerp(hash2(x0, y0, seed), hash2(x0 + 1, y0, seed), sx),
    lerp(hash2(x0, y0 + 1, seed), hash2(x0 + 1, y0 + 1, seed), sx),
    sy,
  );
}

function fbm(x: number, y: number, seed: number, octaves: number): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let freq = 1;
  for (let o = 0; o < octaves; o++) {
    sum += amp * vnoise(x * freq, y * freq, seed + o * 47);
    norm += amp;
    amp *= 0.52;
    freq *= 2.03;
  }
  return sum / norm;
}

// ---- The lows ----

/** Hours between one low and the next, on average. */
const LOW_INTERVAL_H = 36;
/** A low lives about four and a half days; this is the half-width of its depth in time, hours. */
const LOW_LIFE_H = 34;
/** Cloud patterns away from the fronts are carried along at this speed, m/s east and north. */
const DRIFT_E = 9;
const DRIFT_N = 5;

/** The fronts of a low of size 1 in its own frame (u ahead, v to the right), for an occlusion of 0..1. */
function frontShapes(occ: number): Array<{ kind: FrontKind; pts: Array<[number, number]> }> {
  const tu = 0.5 * occ;
  const tv = 0.72 * occ;
  const t = (u: number, v: number): [number, number] => [tu + u, tv + v];
  const out: Array<{ kind: FrontKind; pts: Array<[number, number]> }> = [
    { kind: 'warm', pts: [t(0, 0), t(0.26, 0.3), t(0.46, 0.68), t(0.56, 1.15)] },
    { kind: 'cold', pts: [t(0, 0), t(-0.08, 0.42), t(-0.34, 0.95), t(-0.85, 1.45), t(-1.55, 1.8)] },
  ];
  if (occ > 0.12) out.push({ kind: 'occluded', pts: [[0, 0], [0.24 * occ, 0.06 * occ], [0.44 * occ, 0.32 * occ], [tu, tv]] });
  return out.map((f) => ({ kind: f.kind, pts: smoothLine(f.pts, 5) }));
}

/** Catmull-Rom curve through the points. */
function smoothLine(p: Array<[number, number]>, per: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let i = 0; i + 1 < p.length; i++) {
    const a = p[Math.max(0, i - 1)]!;
    const b = p[i]!;
    const c = p[i + 1]!;
    const d = p[Math.min(p.length - 1, i + 2)]!;
    for (let k = 0; k < per; k++) {
      const t = k / per;
      const f = (j: 0 | 1) => 0.5 * (2 * b[j] + (c[j] - a[j]) * t + (2 * a[j] - 5 * b[j] + 4 * c[j] - d[j]) * t * t + (3 * b[j] - a[j] - 3 * c[j] + d[j]) * t * t * t);
      out.push([f(0), f(1)]);
    }
  }
  out.push(p[p.length - 1]!);
  return out;
}

interface Front {
  kind: FrontKind;
  /** Metres in the low's own frame: u0, v0, u1, v1 for each piece. */
  seg: Float64Array;
}

interface Low extends SynopticLow {
  ue: number;
  un: number;
  shapes: Front[];
  /** Size of the cloud wrapped round the centre, as a share of `radiusM`. */
  core: number;
}

/** All that matters at one moment, worked out once and then sampled at many places. */
export interface SynopticScene {
  readonly model: SynopticModel;
  readonly hour: number;
  readonly lows: readonly SynopticLow[];
  /** Travelling ridges and slow highs. */
  readonly highs: ReadonlyArray<{ x: number; y: number; riseHpa: number; radiusM: number }>;
}

function buildLow(index: number, x: number, y: number, headingDeg: number, speed: number, depth: number, radius: number, occ: number, strength: number): Low {
  const ue = Math.sin(headingDeg * DEG);
  const un = Math.cos(headingDeg * DEG);
  const shapes: Front[] = [];
  const fronts: SynopticFront[] = [];
  for (const f of frontShapes(occ)) {
    const seg = new Float64Array((f.pts.length - 1) * 4);
    f.pts.forEach((p, i) => {
      if (i > 0) seg.set([f.pts[i - 1]![0] * radius, f.pts[i - 1]![1] * radius, p[0] * radius, p[1] * radius], (i - 1) * 4);
    });
    shapes.push({ kind: f.kind, seg });
    fronts.push({ kind: f.kind, points: f.pts.map(([u, v]) => [x + (u * ue + v * un) * radius, y + (u * un - v * ue) * radius]) });
  }
  return { index, x, y, ve: ue * speed, vn: un * speed, depthHpa: depth, radiusM: radius, occlusion: occ, strength, fronts, ue, un, shapes, core: 0.3 };
}

/**
 * How far off a 1980s forecast puts a low: nothing up to 6 h, about 150 km at 12 h and 210 km at 24 h on average, with the centre 2 to 3 mb out.
 * (Mean errors of the American NGM model over the 1988 to 1990 winters, DTIC ADA231162.) The error belongs to one forecast, so a later one differs.
 */
export function forecastError(seed: number, low: number, issuedHour: number, leadH: number): { x: number; y: number; depthHpa: number } {
  if (leadH <= 6) return { x: 0, y: 0, depthHpa: 0 };
  const r = (n: number) => hash2(low * 7 + n, Math.round(issuedHour) + 401, seed + 5261);
  const far = (leadH < 12 ? lerp(0, 150_000, (leadH - 6) / 6) : lerp(150_000, 210_000, (leadH - 12) / 12)) * (0.5 + r(0));
  const angle = r(1) * Math.PI * 2;
  return { x: Math.sin(angle) * far, y: Math.cos(angle) * far, depthHpa: (r(2) - 0.5) * (leadH < 12 ? ((leadH - 6) / 6) * 8 : lerp(8, 12, (leadH - 12) / 12)) };
}

/** The weather systems of one moment. `hour` is the campaign clock (hours since its start; it may be negative).
 * With `leadH`, it is what a forecast made that many hours earlier expects, errors and all; without it, what really happens. */
export function synopticScene(model: SynopticModel, hour: number, leadH = 0): SynopticScene {
  const wrong = (low: number) => forecastError(model.seed, low, hour - leadH, leadH);
  const { seed } = model;
  const lows: SynopticLow[] = [];
  const highs: Array<{ x: number; y: number; riseHpa: number; radiusM: number }> = [];
  const phase = hash2(3, 5, seed) * LOW_INTERVAL_H;
  const k0 = Math.round((hour - phase) / LOW_INTERVAL_H);
  for (let k = k0 - 4; k <= k0 + 4; k++) {
    const r = (n: number) => hash2(k, n, seed + 7919);
    // About one low in six fails to form, which leaves a longer quiet spell under a ridge.
    const quiet = r(0) < 0.16;
    const pass = phase + k * LOW_INTERVAL_H + (r(1) - 0.5) * 18;
    const heading = 30 + r(2) * 45;
    const speed = 10.5 + r(3) * 7;
    // Where it passes: up to 400 km to the left (up the Denmark Strait) or 1,050 km to the right (towards the Faroes).
    const side = -400_000 + r(4) * 1_450_000;
    const dt = hour - pass;
    const ue = Math.sin(heading * DEG);
    const un = Math.cos(heading * DEG);
    const along = dt * 3600 * speed;
    const x = ue * along + un * side;
    const y = un * along - ue * side;
    const age = dt + (r(5) - 0.5) * 22;
    const life = Math.exp(-((age / LOW_LIFE_H) ** 2));
    const depth = (quiet ? 7 : 19 + r(6) * 32) * life;
    const radius = 560_000 + r(7) * 260_000;
    if (depth > 1.2) {
      const occ = smoothstep(-30, 26, age);
      const off = wrong(k);
      lows.push(buildLow(k, x + off.x, y + off.y, heading, speed, Math.max(1.2, depth + off.depthHpa), radius, occ, clamp(depth / 24, 0, 1) * (quiet ? 0.6 : 1)));
    }
    // The ridge behind it, half way to the next low.
    const back = 3600 * speed * (LOW_INTERVAL_H * 0.5);
    const rise = (quiet ? 20 : 7 + r(8) * 9) * Math.exp(-(((dt - LOW_INTERVAL_H * 0.5) / 46) ** 2));
    if (rise > 0.8) highs.push({ x: ue * (along - back) + un * (side * 0.4 + 150_000), y: un * (along - back) - ue * (side * 0.4 + 150_000), riseHpa: rise, radiusM: 620_000 + r(9) * 200_000 });
  }
  for (const p of model.polarLows) {
    const dt = hour - p.hour;
    // It grows in the hours before, comes down from the Denmark Strait and dies over a day.
    const life = dt < 0 ? smoothstep(-3, 0, dt) : 1 - smoothstep(8, 24, dt);
    if (life <= 0.01) continue;
    const off = wrong(10_000 + p.hour);
    const low = buildLow(10_000 + p.hour, 45_000 + dt * 3600 * 1.2 + off.x, 95_000 - dt * 3600 * 5 + off.y, 166, 5.1, 32 * life, 200_000, 1, life);
    lows.push({ ...low, fronts: [], shapes: low.shapes.filter((s) => s.kind === 'occluded'), core: 0.75 } as SynopticLow);
  }
  return { model, hour, lows, highs };
}

/** Pressure at sea level, hPa. */
export function pressureAt(scene: SynopticScene, x: number, y: number): number {
  // High to the south, low towards the pole, the cold high over Greenland and the standing trough south of Iceland.
  let p = 1008 - 13 * Math.tanh(y / 1_500_000);
  p += 9 * Math.exp(-(((x + 950_000) ** 2 + (y - 750_000) ** 2) / 600_000 ** 2));
  p -= 5 * Math.exp(-(((x - 100_000) ** 2 + (y + 750_000) ** 2) / 800_000 ** 2));
  for (const h of scene.highs) p += h.riseHpa * Math.exp(-(((x - h.x) ** 2 + (y - h.y) ** 2) / (h.radiusM * h.radiusM)));
  for (const l of scene.lows) p -= l.depthHpa * Math.exp(-(((x - l.x) ** 2 + (y - l.y) ** 2) / (l.radiusM * l.radiusM)));
  return p;
}

/** Distance to a front in metres, positive ahead of it, and how much of it is left where the line has run out. */
function toFront(f: Front, u: number, v: number): { d: number; end: number } {
  let best = Infinity;
  let sign = 1;
  let over = 0;
  const s = f.seg;
  for (let i = 0; i < s.length; i += 4) {
    const du = s[i + 2]! - s[i]!;
    const dv = s[i + 3]! - s[i + 1]!;
    const ru = u - s[i]!;
    const rv = v - s[i + 1]!;
    const t = (ru * du + rv * dv) / (du * du + dv * dv);
    const c = clamp(t, 0, 1);
    const eu = ru - c * du;
    const ev = rv - c * dv;
    const q = eu * eu + ev * ev;
    if (q < best) {
      best = q;
      sign = du * rv - dv * ru <= 0 ? 1 : -1;
      over = i + 4 >= s.length && t > 1 ? (t - 1) * Math.hypot(du, dv) : 0;
    }
  }
  return { d: sign * Math.sqrt(best), end: f.kind === 'occluded' ? 1 : Math.exp(-((over / 260_000) ** 2)) };
}

/** Wind 10 m above the sea from the pressure field, m/s east and north. */
function surfaceWind(scene: SynopticScene, x: number, y: number): { e: number; n: number } {
  const h = 25_000;
  const px = (pressureAt(scene, x + h, y) - pressureAt(scene, x - h, y)) * 100 / (2 * h);
  const py = (pressureAt(scene, x, y + h) - pressureAt(scene, x, y - h)) * 100 / (2 * h);
  const F = 1.31e-4;
  const geo = 1 / (1.26 * F);
  const ge = -py * geo;
  const gn = px * geo;
  const g = Math.hypot(ge, gn);
  if (g < 1e-6) return { e: 0, n: 0 };
  // The air has to turn round the low, which slows it (gradient wind).
  let r = 2_500_000;
  for (const l of scene.lows) if (l.depthHpa > 6) r = Math.min(r, Math.hypot(x - l.x, y - l.y) + l.radiusM * 0.45);
  const v = (2 * g) / (1 + Math.sqrt(1 + (4 * g) / (F * r)));
  // Friction: two thirds of the speed, turned 18 degrees towards the low.
  const k = (0.68 * Math.min(v, 48)) / g;
  const c = Math.cos(18 * DEG);
  const s = Math.sin(18 * DEG);
  return { e: (ge * c - gn * s) * k, n: (ge * s + gn * c) * k };
}

/** The weather at a place (theatre metres) in a scene. */
export function sampleSynoptic(scene: SynopticScene, x: number, y: number): SynopticSample {
  const { model } = scene;
  const seed = model.seed;
  const carried = scene.hour * 3600;
  const nx = x - DRIFT_E * carried;
  const ny = y - DRIFT_N * carried;
  const warpX = (fbm(nx / 200_000 + 3.1, ny / 200_000 + 1.7, seed + 11, 2) - 0.5) * 70_000;
  const warpY = (fbm(nx / 200_000 + 8.4, ny / 200_000 - 4.2, seed + 29, 2) - 0.5) * 70_000;
  const bg = fbm((nx + warpX) / 340_000 + 1.2, (ny + warpY) / 340_000 - 2.3, seed + 73, 4);
  const fine = fbm(nx / 95_000, ny / 95_000, seed + 137, 3);

  const pressureHpa = pressureAt(scene, x, y);
  const wind = surfaceWind(scene, x, y);
  const speed = Math.hypot(wind.e, wind.n);

  let sheet = 0;
  let rain = 0;
  let veil = 0;
  let slot = 0;
  let warmAir = 0;
  let coldAir = 0;
  let polar = 0;
  for (const l of scene.lows as readonly Low[]) {
    const dx = x + warpX - l.x;
    const dy = y + warpY - l.y;
    const dist = Math.hypot(dx, dy);
    if (dist > l.radiusM * 4.2) continue;
    const u = dx * l.ue + dy * l.un;
    const v = dx * l.un - dy * l.ue;
    const s = l.strength;
    let behindWarm = 0;
    let aheadCold = 0;
    let behindLast = 0;
    for (const f of l.shapes) {
      const { d, end } = toFront(f, u, v);
      const k = s * end;
      if (f.kind === 'cold') {
        aheadCold = smoothstep(-15_000, 15_000, d) * end;
        // A band of heavy rain on the front, a sharp back edge, a clear strip, then showers in the cold air.
        const back = smoothstep(-9_000, 3_000, d);
        sheet = Math.max(sheet, k * back * (1 - smoothstep(45_000, 95_000, d)));
        rain = Math.max(rain, k * back * (1 - smoothstep(15_000, 70_000, d)) * (0.42 + 0.3 * fine), k * Math.exp(-(((d - 4_000) / 6_500) ** 2)) * (0.86 + 0.14 * fine));
        veil = Math.max(veil, k * back * 0.8 * (1 - smoothstep(80_000, 220_000, d)));
        slot = Math.max(slot, k * (1 - back) * smoothstep(-95_000, -50_000, d));
        behindLast = Math.max(behindLast, end * smoothstep(-20_000, -90_000, d));
      } else {
        const occluded = f.kind === 'occluded';
        const width = occluded ? 150_000 : 235_000;
        const back = smoothstep(occluded ? -10_000 : -45_000, 4_000, d);
        sheet = Math.max(sheet, k * back * (1 - smoothstep(width, width + 70_000, d)));
        rain = Math.max(rain, k * back * (1 - smoothstep(width * 0.35, width, d)) * (0.4 + 0.34 * fine));
        if (occluded) rain = Math.max(rain, k * Math.exp(-(((d - 5_000) / 9_000) ** 2)) * (0.62 + 0.3 * fine));
        veil = Math.max(veil, k * smoothstep(-20_000, 0, d) * (0.95 - 0.7 * smoothstep(width + 60_000, width + 330_000, d)) * (1 - smoothstep(width + 330_000, width + 470_000, d)));
        if (occluded) {
          slot = Math.max(slot, 0.8 * k * (1 - back) * smoothstep(-70_000, -35_000, d));
          behindLast = Math.max(behindLast, smoothstep(-15_000, -70_000, d));
        } else {
          behindWarm = (1 - smoothstep(-15_000, 15_000, d)) * end;
        }
      }
    }
    const reach = Math.exp(-((dist / (l.radiusM * 2.6)) ** 4));
    warmAir = Math.max(warmAir, behindWarm * aheadCold * reach * s);
    coldAir = Math.max(coldAir, behindLast * (1 - behindWarm * aheadCold) * reach * s);
    // Cloud and rain wrapped round the centre of a low that is well grown.
    const core = Math.exp(-((dist / (l.radiusM * l.core)) ** 2)) * s * smoothstep(0.3, 0.8, l.occlusion);
    if (l.core > 0.5) polar = Math.max(polar, core);
    sheet = Math.max(sheet, core * 0.95);
    rain = Math.max(rain, core * (0.45 + 0.4 * fine) * (l.core > 0.5 ? 1.3 : 1));
  }

  // Air temperature: colder to the north, warm in the warm sector, cold behind the fronts, and carried by the wind.
  const northerly = clamp(-wind.n / 14, -1, 1);
  let tempC = model.meanTempC + 2.1 - 4.2 * Math.tanh(y / 700_000) - 2.6 * smoothstep(100_000, 900_000, -x) * smoothstep(-200_000, 400_000, y)
    + 4.8 * warmAir - 2.6 * coldAir - 2.8 * northerly;
  tempC = clamp(tempC, -16, Math.max(11, model.meanTempC + 8));

  // Showers form where cold air runs over the open sea and the pressure is not high; highs dry the air out.
  const dry = smoothstep(1010, 1026, pressureHpa);
  const showery = clamp(Math.max(coldAir, 0.55 * smoothstep(0.25, 0.9, northerly)) * smoothstep(3.5, 10, speed) * (1 - 0.85 * dry), 0, 1);
  const stratus = warmAir * (0.62 + 0.5 * bg);

  let cover = 0.57 + (bg - 0.45) * 1.5 + showery * 0.16 - dry * 0.6 + (fine - 0.5) * 0.18;
  cover = clamp(cover, 0, 0.92) * (1 - 0.9 * slot * (1 - sheet));
  cover = Math.max(cover, stratus * 0.95, sheet * 0.98);
  let precip = showery * smoothstep(0.38, 0.68, fine) * 0.72 * (1 - slot);
  precip = Math.max(precip, warmAir * 0.26 * smoothstep(0.4, 0.65, bg), rain);

  // High ground: the air is lifted and rains out on the windward side and is dry and broken in the lee.
  const { x: hx, y: hy, ax, ay } = model.highland;
  const rel = Math.hypot((x - hx) / ax, (y - hy) / ay);
  if (rel < 2.6 && speed > 1) {
    const down = ((x - hx) / ax) * (wind.e / speed) + ((y - hy) / ay) * (wind.n / speed);
    const force = smoothstep(4, 13, speed) * (1 - smoothstep(1.5, 2.6, rel)) * (1 - clamp(polar * 1.6, 0, 1));
    const lee = smoothstep(0.15, 0.95, down) * force;
    const wet = smoothstep(0.15, 0.9, -down) * force;
    cover = clamp(cover * (1 - 0.66 * lee) + wet * 0.2, 0, 1);
    precip = clamp(precip * (1 - 0.72 * lee) * (1 + 0.35 * wet) + wet * 0.12 * smoothstep(0.5, 0.8, cover), 0, 1);
  }

  if (model.moisture < 1) {
    cover *= model.moisture;
    precip *= model.moisture * smoothstep(0.35, 0.6, cover);
  }

  const layered = clamp(Math.max(sheet, warmAir * 0.9), 0, 1);
  const puff = clamp(lerp(0.86, 0.1, layered) + (fine - 0.5) * 0.16, 0.05, 0.98);
  const highCover = clamp(Math.max((0.14 + bg * 0.34) * (1 - 0.35 * dry) * (1 - 0.7 * slot), veil), 0, 1);
  return { pressureHpa, windE: wind.e, windN: wind.n, tempC, cover, precip, puff, highCover };
}

/** How the weather over a place is moving, m/s east and north: with the lows nearby, or with the general drift. */
export function steeringAt(scene: SynopticScene, x: number, y: number): { east: number; north: number } {
  let e = DRIFT_E * 0.25;
  let n = DRIFT_N * 0.25;
  let w = 0.25;
  for (const l of scene.lows) {
    const k = l.strength * Math.exp(-(((x - l.x) ** 2 + (y - l.y) ** 2) / (l.radiusM * 1.6) ** 2));
    e += l.ve * k;
    n += l.vn * k;
    w += k;
  }
  return { east: e / w, north: n / w };
}

/**
 * An hour (0 to 120 days on the model's clock) when the home airfield has the wanted kind of weather, for a flight whose weather the player
 * picks. `windFromDeg` breaks the tie between hours that fit. The rest of the map is then what really goes with that weather.
 */
export function findSynopticHour(model: SynopticModel, kind: string, x: number, y: number, windFromDeg?: number): number {
  // Tall thunderstorms are not something this model makes; they grow best in unstable showery air.
  const want = kind === 'thunder' ? 'showers' : kind;
  let best = 0;
  let bestScore = -Infinity;
  for (let i = 0; i < 480; i++) {
    const hour = i * 6 + 6;
    const scene = synopticScene(model, hour);
    const s = sampleSynoptic(scene, x, y);
    const from = Math.atan2(-s.windE, -s.windN) / DEG;
    const off = windFromDeg === undefined ? 0 : Math.abs(((from - windFromDeg + 540) % 360 + 360) % 360 - 180);
    let score = -off / 3;
    if (classifySynoptic(s) === want) {
      // Better still with something different within a flight's reach: rain to run into, or a clear sky to break out into.
      let wettest = 0;
      let clearest = 1;
      for (let k = 0; k < 14; k++) {
        const r = k < 6 ? 180_000 : 380_000;
        const a = (k < 6 ? k / 6 : (k - 6) / 8) * 2 * Math.PI;
        const p = sampleSynoptic(scene, x + Math.cos(a) * r, y + Math.sin(a) * r);
        wettest = Math.max(wettest, p.precip);
        clearest = Math.min(clearest, p.cover);
      }
      score += 1000 + 90 * smoothstep(0.2, 0.75, wettest) + 60 * smoothstep(0.7, 0.2, clearest);
    }
    if (score > bestScore) {
      bestScore = score;
      best = hour;
    }
    if (bestScore > 1125) break;
  }
  return best;
}

/** The nearest of the game's weather kinds to what a place has. */
export function classifySynoptic(s: Pick<SynopticSample, 'windE' | 'windN' | 'cover' | 'precip' | 'puff'>): string {
  const wind = Math.hypot(s.windE, s.windN);
  if (wind >= 16.5 && ((s.precip >= 0.35 && s.cover >= 0.45) || s.cover >= 0.85)) return 'storm';
  if (s.puff >= 0.45) {
    if (s.precip >= 0.16) return 'showers';
  } else if (s.precip >= 0.4) return 'rain';
  if (s.cover >= 0.7) return 'overcast';
  if (s.cover < 0.24 && s.precip < 0.1) return 'clear';
  return 'fair';
}
