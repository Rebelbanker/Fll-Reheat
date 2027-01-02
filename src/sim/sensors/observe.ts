import { chaffRcs, flareHeat, type Decoy } from '../countermeasures';
import { heatFrom, rcsAt, rcsFlicker, type EngineHeat, type RadarBand, type Signatures, type StoresRcsProfile } from '../signatures';
import { DEG, Quat, Vec3, add, clamp, dot, length, normalize, qRotate, qRotateInv, scale, sub } from '../vec';
import { jammingLossDb } from './jamming';
import { K_OPTICAL, K_RADAR, lineOfSight, type LosResult, type LosTerrain } from './lineOfSight';
import type { SeekerObservation, SeekerSpec } from './seeker';
import { transmission, type AtmosphereField, type Band, type TransmissionResult } from './transmission';

// What a sensor can see of one object this update: line of sight (terrain and the Earth's curve), weather on the line, and how strong the
// object looks to that kind of sensor from that side. The result feeds the seeker state machine (seeker.ts).

/**
 * Ambient daylight scaling for visual/optical target acquisition (`sunZ = sunDir.z`).
 * Clear daytime (`sunZ >= 0.12`) = 1.0; twilight/night (`sunZ <= -0.08`) drops to 0.18 dry / 0.62 in reheat.
 */
export function daylightVisualFactor(sunZ: number, targetInReheat = false): number {
  if (sunZ >= 0.12) return 1.0;
  const darkFloor = targetInReheat ? 0.62 : 0.18;
  if (sunZ <= -0.08) return darkFloor;
  const t = (sunZ + 0.08) / 0.20;
  return darkFloor + (1.0 - darkFloor) * t;
}

/** Scales visual acquisition range by target presented cross-sectional area (45 m² baseline fighter = 1.0x). */
export function visualSizeFactor(presentedAreaM2?: number): number {
  if (presentedAreaM2 === undefined || !Number.isFinite(presentedAreaM2)) return 1.0;
  return clamp(Math.sqrt(Math.max(5, presentedAreaM2) / 45), 0.72, 1.85);
}

/** Something a sensor can look at. */
export interface SensedObject {
  id: string;
  pos: Vec3;
  vel: Vec3;
  /** Body-to-world rotation (x forward, y right, z down in the body). */
  q: Quat;
  signatures: Signatures | null;
  engine: EngineHeat;
  mach: number;
  gearDown: number;
  bayOpen: number;
  /** Radar cross section added by external stores (square metres). */
  storesRcsM2: number;
  /** Optional directional store RCS profile (wings/pylons/MER corner reflectors). */
  storesRcs?: StoresRcsProfile;
  /** Strength of its radar jammer while it is switched on, dB (see jamming.ts). */
  ecmDb?: number;
  /** Seed for the radar echo's flicker (so each object flickers in its own way). */
  seed: number;
  /**
   * Where its heat comes from, in its own axes (forward, right, down metres from its middle): the engine exhausts. A heat-seeker steers for
   * these, not for the middle of the airframe. None given: the middle.
   */
  hotSpotsBody?: Vec3[];
}

/**
 * The point a heat-seeker steers for. Far off, several engines blur into one spot and it sees their middle. Once they are further apart than
 * half its field of view it can tell them apart and follows the one nearest to where it is already looking (so it settles on one engine and
 * stays on it). Engines are equally hot here, so "brightest" does not come into it.
 */
export function heatAimPoint(spec: SeekerSpec, from: Vec3, target: SensedObject, pointing?: Vec3): Vec3 {
  const spots = target.hotSpotsBody;
  if (!spots || spots.length === 0) return target.pos;
  const world = spots.map((b) => add(target.pos, qRotate(target.q, b)));
  if (world.length === 1) return world[0]!;
  const centre = scale(world.reduce((a, p) => add(a, p), { x: 0, y: 0, z: 0 }), 1 / world.length);
  const toCentre = normalize(sub(centre, from));
  const angle = (p: Vec3, u: Vec3) => Math.acos(Math.max(-1, Math.min(1, dot(normalize(sub(p, from)), u))));
  const spread = Math.max(...world.map((p) => angle(p, toCentre)));
  if (spread <= (spec.fovDeg / 2) * DEG) return centre;
  const look = pointing ? normalize(pointing) : toCentre;
  let best = world[0]!;
  for (const p of world) if (angle(p, look) < angle(best, look)) best = p;
  return best;
}

export interface SensorEnvironment {
  los: LosTerrain | null;
  air: AtmosphereField | null;
  /** Unit vector towards the sun, world axes (x east, y north, z up). */
  sunDir: Vec3;
  /** Share of sunlight reaching a point through the cloud (from the weather), for the sun as a decoy. */
  sunTransmissionAt?: (p: Vec3) => number;
  /** Wind velocity at a point and time (SAM missiles and decoys drift with it). */
  windAt?: (p: Vec3, t: number) => Vec3;
}

export interface ObservationDetail {
  obs: SeekerObservation;
  los: LosResult | null;
  trans: TransmissionResult | null;
  /** Infrared heat or radar cross section actually seen (before range). */
  strength: number;
}

const radarBandOf = (b: Band): RadarBand => (b === 'radar-s' ? 's' : b === 'radar-vhf' ? 'vhf' : 'x');

/** Weather losses that count as "blocked by cloud": the signal is down to about a hundredth (20 dB) by cloud alone. */
const CLOUD_BLOCK_DB = 20;

/** What a heat-seeker (or other optical seeker) at `from` sees of `target`. */
export function observeHeat(spec: SeekerSpec, from: Vec3, target: SensedObject, env: SensorEnvironment, pointing?: Vec3): ObservationDetail {
  const aim = heatAimPoint(spec, from, target, pointing);
  const d = sub(aim, from);
  const R = length(d);
  const dir = scale(d, 1 / Math.max(R, 1e-6));
  const obs: SeekerObservation = {
    id: target.id,
    decoy: false,
    dir,
    rangeM: R,
    snr: 0,
    blocked: null,
    irTargetReheat: Math.max(0, Math.min(1, target.engine.reheat)),
    irTargetPower: Math.max(0, Math.min(1, target.engine.power)),
  };
  const los = env.los ? lineOfSight(env.los, from, aim, { k: K_OPTICAL }) : null;
  if (los && !los.clear) {
    obs.blocked = los.blockedBy ?? 'terrain';
    return { obs, los, trans: null, strength: 0 };
  }
  const trans = transmission(env.air, from, aim, spec.band);
  let strength = 0;
  if (target.signatures && spec.ir) {
    const toSeekerBody = qRotateInv(target.q, scale(dir, -1));
    const h = heatFrom(target.signatures.infrared, toSeekerBody, target.engine, target.mach);
    const w = spec.ir.sees;
    strength = w.tailpipe * h.tailpipe + w.plume * h.plume + w.skin * h.skin;
  }
  const rr = R / spec.refRangeM;
  obs.snr = (strength * trans.t) / Math.max(rr * rr, 1e-9);
  if (strength <= 1e-6) obs.blocked = 'aspect';
  else if (trans.cloudDb >= CLOUD_BLOCK_DB && obs.snr < spec.loseSnr) obs.blocked = 'cloud';
  return { obs, los, trans, strength };
}

/** The sun, seen by a heat-seeker: a decoy as bright as the seeker's data says, dimmed by the cloud in front of it. */
export function observeSun(spec: SeekerSpec, from: Vec3, env: SensorEnvironment): SeekerObservation {
  const t = env.sunTransmissionAt ? env.sunTransmissionAt(from) : 1;
  return { id: 'sun', decoy: true, dir: env.sunDir, rangeM: 1.5e11, snr: (spec.ir?.sunSnr ?? 0) * t, blocked: (spec.ir?.sunSnr ?? 0) * t > 0 ? null : 'cloud' };
}

/** Is the sun inside the cone around a direction where it dazzles the seeker? */
export const sunInCone = (spec: SeekerSpec, pointing: Vec3, sunDir: Vec3): boolean =>
  Math.acos(Math.max(-1, Math.min(1, dot(pointing, sunDir)))) <= Math.max(spec.fovDeg / 2, spec.ir?.sunConeDeg ?? 0) * DEG;

/**
 * What a radar at `from` (moving at `fromVel`) sees of `target`: two-way weather losses, the target's radar cross section from that side
 * (with its flicker), the range, terrain and the Earth's curve, and the ground echo that hides a target moving across the beam over the
 * ground (the Doppler "notch").
 */
export function observeRadar(spec: SeekerSpec, from: Vec3, fromVel: Vec3, target: SensedObject, env: SensorEnvironment, groundRadar: boolean): ObservationDetail {
  const d = sub(target.pos, from);
  const R = length(d);
  const dir = scale(d, 1 / Math.max(R, 1e-6));
  const obs: SeekerObservation = { id: target.id, decoy: false, dir, rangeM: R, snr: 0, blocked: null };
  const radar = spec.radar ?? { notchMs: 0, clutterElevDeg: 0, maxRangeM: Infinity };
  if (R > radar.maxRangeM) {
    obs.blocked = 'range';
    return { obs, los: null, trans: null, strength: 0 };
  }
  const los = env.los ? lineOfSight(env.los, from, target.pos, { k: K_RADAR }) : null;
  if (los && !los.clear) {
    obs.blocked = los.blockedBy ?? 'terrain';
    return { obs, los, trans: null, strength: 0 };
  }
  const trans = transmission(env.air, from, target.pos, spec.band);
  let sigma = 0;
  if (target.signatures) {
    const toRadarBody = qRotateInv(target.q, scale(dir, -1));
    const sig = target.signatures.radar;
    sigma = rcsAt(sig, radarBandOf(spec.band), toRadarBody, {
      gearDown: target.gearDown,
      bayOpen: target.bayOpen,
      storesM2: target.storesRcsM2,
      storesProfile: target.storesRcs,
      mach: target.mach,
    });
    sigma *= rcsFlicker(toRadarBody, sig.flickerCorrelationDeg, target.seed);
  }
  // The ground echo: a target low against the ground (from a ground radar, low over the horizon; from the air, looking down
  // toward the surface) moving nearly across the beam has the same Doppler shift as the ground and is filtered out with it.
  const elevDeg = Math.asin(Math.max(-1, Math.min(1, dir.z))) / DEG;
  const targetGround = env.los ? Math.max(env.los.heightAt(target.pos.x, target.pos.y), 0) : 0;
  const targetAgl = Math.max(0, target.pos.z - targetGround);
  const beamGroundDistM = !groundRadar && elevDeg < -0.5 ? Math.max(0, from.z) / Math.max(-dir.z, 0.01) : Infinity;
  const againstGround = groundRadar
    ? elevDeg < radar.clutterElevDeg
    : (elevDeg < -0.5 && (targetAgl < 2_500 || beamGroundDistM <= R * 1.4));
  if (radar.minAltM !== undefined && targetAgl < radar.minAltM) {
    obs.blocked = 'multipath';
    obs.snr = 0;
    return { obs, los, trans, strength: sigma };
  }
  const rr = R / spec.refRangeM;
  obs.snr = (sigma * trans.t * trans.t) / Math.max(rr * rr * rr * rr, 1e-12);
  // The target's jammer (jamming.ts). It cuts the range the radar works at and adds angular tracking jitter; close in, the echo still comes through.
  if (spec.band === 'radar-x') {
    const lossDb = jammingLossDb(target.ecmDb, target.pos, target.vel, from, radar.jamFactor);
    if (lossDb > 0) obs.snr *= 10 ** (-lossDb / 10);
    if (lossDb > 0.5) obs.jamJitterDeg = (lossDb / 9) * (radar.jamFactor ?? 1) * 0.75;
  }
  // Surface clutter loss (1980s SAMs & ship radars lose range against low-flying targets in land/sea clutter, worse in rain/storms).
  if (againstGround && radar.clutterLossDb && radar.clutterLossDb > 0) {
    let clutterFrac: number;
    if (groundRadar) {
      clutterFrac = Math.max(0, Math.min(1, 1 - Math.max(0, elevDeg) / Math.max(radar.clutterElevDeg, 0.5)));
    } else {
      const overLand = targetGround > 2;
      const aglFrac = clamp(1 - targetAgl / 2_500, 0.25, 1);
      const surfaceScale = overLand ? 1.15 : 0.80;
      clutterFrac = clamp(Math.max(aglFrac * surfaceScale, Math.min(1, -elevDeg / 12)), 0.2, 1.15);
    }
    const rain = env.air ? Math.max(0, Math.min(1, env.air.rainMmH(target.pos.x, target.pos.y, target.pos.z) / 25)) : 0;
    const lossDb = radar.clutterLossDb * clutterFrac * (1 + 0.35 * rain);
    obs.snr *= 10 ** (-lossDb / 10);
  }
  // Low-altitude multipath: below multipathAltM, image reflections fade SNR and add angular tracking jitter.
  if (radar.multipathAltM !== undefined && radar.multipathAltM > 0 && targetAgl < radar.multipathAltM) {
    const mp = Math.max(0, Math.min(1, 1 - targetAgl / radar.multipathAltM));
    obs.snr *= 1 - 0.65 * mp * mp;
    obs.multipathDeg = (radar.multipathNoiseDeg ?? 1.8) * mp * mp;
  }
  const radialGround = Math.abs(dot(target.vel, dir));
  const closing = dot(sub(target.vel, fromVel), dir);
  void closing;
  if (againstGround && (groundRadar ? radialGround < radar.notchMs : (length(target.vel) > 40 && radialGround < radar.notchMs))) {
    obs.blocked = 'notch';
    obs.snr = 0;
  }
  return { obs, los, trans, strength: sigma };
}

/**
 * A flare, seen by a heat-seeker: a hot point that shines the same way in every direction, as bright as its burn allows at this age and
 * height, seen through the terrain and weather like anything else. It is a short-wave source like a hot tailpipe, so the seeker sees it
 * with its tailpipe weight. A flare that is not lit, or blocked, comes back with zero signal.
 */
export function observeFlare(spec: SeekerSpec, from: Vec3, d: Decoy, env: SensorEnvironment): SeekerObservation {
  const v = sub(d.pos, from);
  const R = length(v);
  const dir = scale(v, 1 / Math.max(R, 1e-6));
  const obs: SeekerObservation = { id: d.id, decoy: true, dir, rangeM: R, snr: 0, blocked: null };
  const heat = flareHeat(d.spec, d.ageS, d.pos.z) * (spec.ir?.sees.tailpipe ?? 0);
  if (heat <= 1e-6) {
    obs.blocked = 'aspect';
    return obs;
  }
  if (env.los) {
    const los = lineOfSight(env.los, from, d.pos, { k: K_OPTICAL });
    if (!los.clear) {
      obs.blocked = los.blockedBy ?? 'terrain';
      return obs;
    }
  }
  const trans = transmission(env.air, from, d.pos, spec.band);
  const rr = R / spec.refRangeM;
  obs.snr = (heat * trans.t) / Math.max(rr * rr, 1e-9);
  if (trans.cloudDb >= CLOUD_BLOCK_DB && obs.snr < spec.loseSnr) obs.blocked = 'cloud';
  return obs;
}

/**
 * A chaff cloud, seen by a radar: its echo at this age (no flicker of its own: thousands of fibres average out), two-way weather losses,
 * terrain and the Earth's curve, and the ground echo like a target (chaff low over the ground, barely moving towards the radar, is filtered
 * out with the ground). Whether the radar can tell it apart from what it follows (range and Doppler gates) is decided by the caller, which
 * knows what that is. Also returns its speed towards the radar, m/s.
 */
export function observeChaff(spec: SeekerSpec, from: Vec3, fromVel: Vec3, d: Decoy, env: SensorEnvironment, groundRadar: boolean): { obs: SeekerObservation; closingMs: number } {
  const v = sub(d.pos, from);
  const R = length(v);
  const dir = scale(v, 1 / Math.max(R, 1e-6));
  const obs: SeekerObservation = { id: d.id, decoy: true, dir, rangeM: R, snr: 0, blocked: null };
  const closingMs = dot(sub(d.vel, fromVel), dir);
  const radar = spec.radar ?? { notchMs: 0, clutterElevDeg: 0, maxRangeM: Infinity };
  const sigma = chaffRcs(d.spec, radarBandOf(spec.band), d.ageS);
  if (sigma <= 1e-6) {
    obs.blocked = 'aspect';
    return { obs, closingMs };
  }
  if (R > radar.maxRangeM) {
    obs.blocked = 'range';
    return { obs, closingMs };
  }
  if (env.los) {
    const los = lineOfSight(env.los, from, d.pos, { k: K_RADAR });
    if (!los.clear) {
      obs.blocked = los.blockedBy ?? 'terrain';
      return { obs, closingMs };
    }
  }
  const trans = transmission(env.air, from, d.pos, spec.band);
  const rr = R / spec.refRangeM;
  obs.snr = (sigma * trans.t * trans.t) / Math.max(rr * rr * rr * rr, 1e-12);
  const elevDeg = Math.asin(Math.max(-1, Math.min(1, dir.z))) / DEG;
  const againstGround = groundRadar ? elevDeg < radar.clutterElevDeg : elevDeg < 0;
  if (againstGround && Math.abs(closingMs) < radar.notchMs) {
    obs.blocked = 'notch';
    obs.snr = 0;
  }
  return { obs, closingMs };
}

/**
 * Can a radar tell `other` apart from what it follows (`ref`)? A Doppler radar can when their speeds towards it differ by more than its
 * Doppler gate; a pulse radar, when they are farther apart in range than its range gate. Returns the reason it can ('doppler', 'range gate')
 * or null when it cannot and they blend.
 */
export function radarSeparates(spec: SeekerSpec, ref: { rangeM: number; closingMs: number }, other: { rangeM: number; closingMs: number }): string | null {
  const r = spec.radar;
  if (!r) return null;
  if (r.dopplerGateMs !== undefined && Math.abs(other.closingMs - ref.closingMs) > r.dopplerGateMs) return 'doppler';
  if (r.rangeGateM !== undefined && Math.abs(other.rangeM - ref.rangeM) > r.rangeGateM) return 'range gate';
  return null;
}

/**
 * Screening attenuation and angular scintillation caused by lingering chaff clouds deployed across a radar's
 * line of sight (`from` -> `targetPos`), modeling 1980s package chaff corridors.
 */
export function chaffCorridorAttenuation(
  from: Vec3,
  targetPos: Vec3,
  decoys: ReadonlyArray<Decoy>,
  jamFactor = 0.85,
): { snrScale: number; jitterDeg: number } {
  const seg = sub(targetPos, from);
  const lenSq = dot(seg, seg);
  if (lenSq < 1e-3 || decoys.length === 0) return { snrScale: 1, jitterDeg: 0 };
  let rawLossDb = 0;
  let rawJitter = 0;
  for (const d of decoys) {
    if (d.done || d.kind !== 'chaff' || d.ageS < 0.25 || d.ageS > 12.0) continue;
    const tProj = dot(sub(d.pos, from), seg) / lenSq;
    if (tProj < 0.05 || tProj > 1.05) continue;
    const closest = add(from, scale(seg, tProj));
    const perp = length(sub(d.pos, closest));
    if (perp >= 450) continue;
    const cloudStrength = (1 - perp / 450) * clamp(1 - (d.ageS - 0.25) / 11.75, 0.2, 1.0);
    rawLossDb += 3.2 * cloudStrength;
    rawJitter += 0.24 * cloudStrength;
  }
  if (rawLossDb <= 0) return { snrScale: 1, jitterDeg: 0 };
  const eff = clamp(jamFactor, 0.35, 1.15);
  const lossDb = Math.min(6.0, rawLossDb) * eff;
  return {
    snrScale: 10 ** (-lossDb / 10),
    jitterDeg: Math.min(0.45, rawJitter) * eff,
  };
}
