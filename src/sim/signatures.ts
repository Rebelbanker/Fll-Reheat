import { DEG, Vec3, clamp } from './vec';

// How each object looks to the three kinds of sensor: radar (radar cross section), infrared (how hot it looks from a given side) and the
// eye or a TV camera (how big it looks). Pure maths and data; no graphics. Plan: claude/WEAPONS-PLAN.md section 4c.
//
// Directions are given in the object's own body axes (x forward, y right, z down), as the unit vector FROM the object TOWARDS the sensor.

export type RadarBand = 'x' | 's' | 'vhf';
export const RADAR_BANDS: RadarBand[] = ['x', 's', 'vhf'];

/** Radar cross section by direction for one radar band: sector averages in square metres, the same on both sides. */
export interface RcsTable {
  band: RadarBand;
  /** Angle from the nose, 0 (nose-on) to 180 (tail-on), increasing. */
  azDeg: number[];
  /** Height of the radar seen from the aircraft: negative = the radar is below it, positive = above. Increasing. */
  elDeg: number[];
  /** m2[elIndex][azIndex], square metres. */
  m2: number[][];
}

export interface RadarSignature {
  tables: RcsTable[];
  /** Added (square metres) while the landing gear is down, seen from any side. */
  gearDownM2: number;
  /** Added while the bomb-bay doors are open, seen from below. */
  bayOpenM2: number;
  /** How many degrees the viewing angle must change for the echo's flicker to change completely. */
  flickerCorrelationDeg: number;
}

/**
 * Heat, in reference units: 1 = one fighter engine at military power seen from dead astern. Totals for the whole aircraft.
 * The tail pipe (hot metal) shows only from behind; the exhaust plume from every side but less from the front; the skin, heated by the
 * air at speed, from every side.
 */
export interface InfraredSignature {
  tailpipe: { idle: number; military: number; reheat: number };
  plume: { idle: number; military: number; reheat: number };
  skinPerMach2: number;
}

/** How big the object looks to an eye or a camera: area it presents seen from the front, the side and above (square metres). */
export interface VisualSignature {
  presentedAreaM2: { front: number; side: number; top: number };
}

export interface Signatures {
  radar: RadarSignature;
  infrared: InfraredSignature;
  visual: VisualSignature;
}

// ---- Radar cross section ----

const findSpan = (xs: number[], x: number): [number, number, number] => {
  if (x <= xs[0]!) return [0, 0, 0];
  const n = xs.length - 1;
  if (x >= xs[n]!) return [n, n, 0];
  let i = 0;
  while (xs[i + 1]! < x) i++;
  return [i, i + 1, (x - xs[i]!) / (xs[i + 1]! - xs[i]!)];
};

/** Angles (degrees) of a direction in body axes: from the nose (0..180) and up/down (positive = above the aircraft). */
export function aspectAngles(dirBody: Vec3): { azDeg: number; elDeg: number } {
  const n = Math.hypot(dirBody.x, dirBody.y, dirBody.z) || 1;
  const x = dirBody.x / n;
  const z = dirBody.z / n;
  const elDeg = Math.asin(clamp(-z, -1, 1)) / DEG;
  const horiz = Math.hypot(x, dirBody.y / n);
  const azDeg = horiz < 1e-9 ? 90 : Math.acos(clamp(x / horiz, -1, 1)) / DEG;
  return { azDeg, elDeg };
}

/** The table for a band; a band without its own table uses the X-band one (ordinary 1980s aircraft look much the same in every band). */
export function tableFor(sig: RadarSignature, band: RadarBand): RcsTable {
  return sig.tables.find((t) => t.band === band) ?? sig.tables.find((t) => t.band === 'x') ?? sig.tables[0]!;
}

/**
 * Average radar cross section (square metres) seen from a direction, blended smoothly between the table's directions. The blend is done in
 * decibels, because the numbers can differ a hundred times from one direction to the next.
 */
export function rcsAt(sig: RadarSignature, band: RadarBand, dirBody: Vec3, extras: { gearDown?: number; bayOpen?: number; storesM2?: number } = {}): number {
  const t = tableFor(sig, band);
  const { azDeg, elDeg } = aspectAngles(dirBody);
  const [a0, a1, fa] = findSpan(t.azDeg, azDeg);
  const [e0, e1, fe] = findSpan(t.elDeg, elDeg);
  const db = (e: number, a: number) => 10 * Math.log10(Math.max(t.m2[e]![a]!, 1e-9));
  const v0 = db(e0, a0) + (db(e0, a1) - db(e0, a0)) * fa;
  const v1 = db(e1, a0) + (db(e1, a1) - db(e1, a0)) * fa;
  let m2 = 10 ** ((v0 + (v1 - v0) * fe) / 10);
  m2 += (extras.gearDown ?? 0) * sig.gearDownM2;
  // Open bay doors show from below only.
  if (elDeg < 0) m2 += (extras.bayOpen ?? 0) * sig.bayOpenM2 * Math.sin(-elDeg * DEG);
  m2 += extras.storesM2 ?? 0;
  return m2;
}

const hash3 = (i: number, j: number, seed: number): number => {
  let h = (Math.imul(i, 374761393) + Math.imul(j, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
};

/** A standard normal value at a lattice point (Box-Muller from two hashed uniforms). */
const gaussAt = (i: number, j: number, seed: number): number => {
  const u1 = Math.max(hash3(i, j, seed), 1e-12);
  const u2 = hash3(i, j, seed + 7919);
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
};

/** Smooth noise over viewing angle with an exact standard normal spread at every point (the blend weights are renormalised). */
function smoothGauss(u: number, v: number, seed: number): number {
  const i = Math.floor(u);
  const j = Math.floor(v);
  const fu = u - i;
  const fv = v - j;
  const w = [(1 - fu) * (1 - fv), fu * (1 - fv), (1 - fu) * fv, fu * fv];
  const g = [gaussAt(i, j, seed), gaussAt(i + 1, j, seed), gaussAt(i, j + 1, seed), gaussAt(i + 1, j + 1, seed)];
  const num = w[0]! * g[0]! + w[1]! * g[1]! + w[2]! * g[2]! + w[3]! * g[3]!;
  const den = Math.sqrt(w[0]! * w[0]! + w[1]! * w[1]! + w[2]! * w[2]! + w[3]! * w[3]!);
  return num / den;
}

/**
 * The echo's flicker: a factor to multiply the average radar cross section by, averaging 1 but often far below or above it, as a real echo does
 * when the many reflecting parts of an aircraft add up and cancel out (the textbook "Swerling 1" spread: an exponential distribution). It is a
 * fixed function of the viewing angle and the seed, so the same geometry always gives the same answer (replays, a server), and it changes
 * faster when the viewing angle changes faster.
 */
export function rcsFlicker(dirBody: Vec3, correlationDeg: number, seed: number): number {
  const { azDeg, elDeg } = aspectAngles(dirBody);
  const side = dirBody.y >= 0 ? 0 : 1000; // the two sides flicker independently
  const u = azDeg / Math.max(correlationDeg, 0.01) + side;
  const v = elDeg / Math.max(correlationDeg, 0.01);
  const g1 = smoothGauss(u, v, seed);
  const g2 = smoothGauss(u, v, seed + 104729);
  return (g1 * g1 + g2 * g2) / 2;
}

/** How far away a radar sees a target: the range for a 1 m2 target, times the fourth root of the target's size and of the two-way transmission. */
export function radarRangeForRcs(refRangeM: number, rcsM2: number, twoWayTransmission = 1): number {
  return refRangeM * Math.pow(Math.max(rcsM2 * twoWayTransmission, 0), 0.25);
}

// ---- Infrared ----

export interface EngineHeat {
  /** Dry power, 0 (idle) to 1 (military). */
  power: number;
  /** Reheat, 0 to 1. */
  reheat: number;
}

export interface HeatParts {
  tailpipe: number;
  plume: number;
  skin: number;
}

/**
 * How hot the object looks from a direction, split into the parts a seeker may or may not see. Visibility by side (estimated): the tail pipe
 * shows only from behind, strongest dead astern; the plume shows from every side, most from the side, least from the front where the
 * airframe hides it.
 */
export function heatFrom(sig: InfraredSignature, dirBody: Vec3, engine: EngineHeat, mach: number): HeatParts {
  const n = Math.hypot(dirBody.x, dirBody.y, dirBody.z) || 1;
  const fromTail = Math.acos(clamp(-dirBody.x / n, -1, 1)); // 0 = dead astern
  const tailpipeVis = fromTail < Math.PI / 2 ? Math.cos(fromTail) : 0;
  const s = Math.sin(fromTail);
  const plumeVis = fromTail <= Math.PI / 2 ? 0.8 + 0.2 * s : 0.3 + 0.7 * s;
  const p = clamp(engine.power, 0, 1);
  const r = clamp(engine.reheat, 0, 1);
  const level = (t: { idle: number; military: number; reheat: number }) => t.idle + (t.military - t.idle) * p + (t.reheat - t.military) * r;
  return {
    tailpipe: level(sig.tailpipe) * tailpipeVis,
    plume: level(sig.plume) * plumeVis,
    skin: sig.skinPerMach2 * mach * mach,
  };
}
