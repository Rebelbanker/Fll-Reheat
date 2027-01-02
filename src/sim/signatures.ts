import { DEG, Vec3, clamp, normalize, qRotateInv, scale, sub, type Quat } from './vec';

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

export interface RadarShapingSpec {
  intake: 's-duct-hidden' | 'shock-cone' | 'curved-duct' | 'straight-duct' | 'turboprop' | 'turboshaft';
  leadingEdgeSweepDeg: number;
  /** Optional [minSweepDeg, maxSweepDeg] for swing-wing aircraft (F-14A, MiG-23MLD, Tu-22M3) whose leading-edge flash shifts with Mach. */
  variableSweepDeg?: [number, number];
  canopy: 'coated' | 'standard' | 'framed-bomber';
  fins: 'single' | 'twin-upright' | 'twin-canted';
  skin?: 'metal' | 'composite-partial' | 'ram-edges';
  rotors?: 'none' | 'prop' | 'contra-prop' | 'helo-rotor';
}

export interface StoresRcsProfile {
  /** Nose-on X-band RCS (m2) from external stores, racks, and pylons. */
  frontalM2: number;
  /** Broadside (az ~90 deg) X-band RCS (m2) from cylindrical bodies, fins, and pylon slabs. */
  beamM2: number;
  /** Tail-on (az ~180 deg) X-band RCS (m2) from nozzles, retarder housings, and rack aft faces. */
  tailM2: number;
  /** Dihedral/trihedral wing-pylon-MER corner-reflector RCS (m2), peaking quartering/ventral. */
  cornerM2: number;
  /** Share (0..1) of external store RCS mounted under the wing (partially masked in steep look-down). */
  underwingFrac: number;
  /** Long-wave VHF scaling factor (0.2..0.75). */
  vhfScale: number;
}

export const ZERO_STORES_RCS: StoresRcsProfile = {
  frontalM2: 0,
  beamM2: 0,
  tailM2: 0,
  cornerM2: 0,
  underwingFrac: 0,
  vhfScale: 0.35,
};

export interface RadarSignature {
  tables: RcsTable[];
  /** Added (square metres) while the landing gear is down, seen from any side. */
  gearDownM2: number;
  /** Added while the bomb-bay doors are open, seen from below. */
  bayOpenM2: number;
  /** How many degrees the viewing angle must change for the echo's flicker to change completely. */
  flickerCorrelationDeg: number;
  /** Optional physical-geometry traits used to synthesize & audit multi-band RCS tables. */
  shaping?: RadarShapingSpec;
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

/** Directional radar cross section (m2) of external pylons, racks, and stores from a body-frame viewing vector. */
export function storesRcsAt(profile: StoresRcsProfile, dirBody: Vec3, band: RadarBand): number {
  const { azDeg, elDeg } = aspectAngles(dirBody);
  const azRad = azDeg * DEG;
  const sinA = Math.sin(azRad);
  const cosA = Math.cos(azRad);
  const fwdW = cosA > 0 ? cosA * cosA : 0;
  const aftW = cosA < 0 ? cosA * cosA : 0;
  const beamW = sinA * sinA * sinA;
  const cornerW = 0.45 + 0.55 * sinA;
  const xBase = profile.frontalM2 * fwdW + profile.beamM2 * beamW + profile.tailM2 * aftW + profile.cornerM2 * cornerW;
  // Ground SAMs looking up into underwing pylons/MERs see full/enhanced corner return; steep look-down is shadowed by the wing above.
  const elMask = elDeg < -5
    ? 1.0 + 0.22 * clamp((-elDeg - 5) / 40, 0, 1)
    : 1.0 - 0.55 * clamp((elDeg - 10) / 35, 0, 1);
  const visFactor = (1 - profile.underwingFrac) + profile.underwingFrac * elMask;
  const bandScale = band === 'x' ? 1.0 : band === 's' ? 0.88 : profile.vhfScale;
  return xBase * visFactor * bandScale;
}

/**
 * Average radar cross section (square metres) seen from a direction, blended smoothly between the table's directions. The blend is done in
 * decibels, because the numbers can differ a hundred times from one direction to the next.
 */
export function rcsAt(
  sig: RadarSignature,
  band: RadarBand,
  dirBody: Vec3,
  extras: { gearDown?: number; bayOpen?: number; storesM2?: number; storesProfile?: StoresRcsProfile; mach?: number } = {},
): number {
  const t = tableFor(sig, band);
  const { azDeg, elDeg } = aspectAngles(dirBody);
  const [a0, a1, fa] = findSpan(t.azDeg, azDeg);
  const [e0, e1, fe] = findSpan(t.elDeg, elDeg);
  const db = (e: number, a: number) => 10 * Math.log10(Math.max(t.m2[e]![a]!, 1e-9));
  const v0 = db(e0, a0) + (db(e0, a1) - db(e0, a0)) * fa;
  const v1 = db(e1, a0) + (db(e1, a1) - db(e1, a0)) * fa;
  let m2 = 10 ** ((v0 + (v1 - v0) * fe) / 10);
  // Variable-sweep wings shift their leading-edge specular flash angle as Mach sweeps the wing from forward to aft.
  if (sig.shaping?.variableSweepDeg && extras.mach !== undefined && band !== 'vhf') {
    const [minSw, maxSw] = sig.shaping.variableSweepDeg;
    const frac = clamp((extras.mach - 0.55) / 0.60, 0, 1);
    const liveSweep = minSw + (maxSw - minSw) * frac;
    const basePeakAz = clamp(90 - sig.shaping.leadingEdgeSweepDeg, 12, 85);
    const livePeakAz = clamp(90 - liveSweep, 12, 85);
    if (Math.abs(livePeakAz - basePeakAz) > 2) {
      const elWeight = Math.max(0.25, Math.cos(elDeg * DEG));
      const baseGauss = Math.exp(-0.5 * ((azDeg - basePeakAz) / 14) ** 2);
      const liveGauss = Math.exp(-0.5 * ((azDeg - livePeakAz) / 14) ** 2);
      const edgeAmp = (band === 'x' ? 1.8 : 1.1) * elWeight;
      m2 = Math.max(0.25, m2 + edgeAmp * (liveGauss - baseGauss));
    }
  }
  m2 += (extras.gearDown ?? 0) * sig.gearDownM2;
  // Open bay doors show from below only.
  if (elDeg < 0) m2 += (extras.bayOpen ?? 0) * sig.bayOpenM2 * Math.sin(-elDeg * DEG);
  m2 += extras.storesProfile ? storesRcsAt(extras.storesProfile, dirBody, band) : (extras.storesM2 ?? 0);
  return m2;
}

/** Aspect-aware target RCS (m2) seen from an arbitrary world `observerPos` (accounts for gear, open bay, variable sweep, and directional stores). */
export function entityRcsAt(
  ent: {
    pos: Vec3;
    q: Quat;
    signatures: Signatures | null;
    gearDown: number;
    bayOpen: number;
    storesRcsM2: number;
    storesRcs?: StoresRcsProfile;
    mach?: number;
  },
  observerPos: Vec3,
  band: RadarBand = 'x',
  fallbackM2 = 5.5,
): number {
  const d = sub(observerPos, ent.pos);
  const n = Math.hypot(d.x, d.y, d.z);
  const dirWorld = n > 1e-3 ? scale(d, 1 / n) : { x: 1, y: 0, z: 0 };
  const toObserverBody = qRotateInv(ent.q, dirWorld);
  if (!ent.signatures) {
    return fallbackM2 + (ent.storesRcs ? storesRcsAt(ent.storesRcs, toObserverBody, band) : ent.storesRcsM2);
  }
  return rcsAt(ent.signatures.radar, band, toObserverBody, {
    gearDown: ent.gearDown,
    bayOpen: ent.bayOpen,
    storesM2: ent.storesRcsM2,
    storesProfile: ent.storesRcs,
    mach: ent.mach,
  });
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
