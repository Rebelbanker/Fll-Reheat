import { atmosphere } from '../atmosphere';
import { lookup } from '../tables';
import { G0, clamp, dot, length, sub, type Vec3 } from '../vec';
import type { WeaponSpec } from '../weapons';
import { flightSpecOf, thrustAt, type MissileFlightSpec } from './missileFlight';

export type DlzZone = 'out' | 'max' | 'ne' | 'min';

/**
 * Estimates remaining missile time-to-go (s) against `targetPos`/`targetVel` using closing velocity along LOS.
 */
export function missileTtgS(
  missilePos: Vec3,
  missileVel: Vec3 | null | undefined,
  targetPos: Vec3,
  targetVel: Vec3,
): number {
  const toTarget = sub(targetPos, missilePos);
  const dist = Math.max(1, length(toTarget));
  if (!missileVel) return clamp(dist / 650, 0.2, 120);
  const losHat = { x: toTarget.x / dist, y: toTarget.y / dist, z: toTarget.z / dist };
  const closingMs = dot(sub(missileVel, targetVel), losHat);
  const effSpeed = closingMs > 40 ? closingMs : Math.max(300, length(missileVel));
  return clamp(dist / effSpeed, 0.2, 120);
}

export interface DlzSnapshot {
  weaponLabel: string;
  rangeM: number;
  rMaxM: number;
  rNeM: number;
  rMinM: number;
  /** Predicted missile time-of-impact at `rangeM` (seconds; capped to kinematic flight limit when out of range). */
  tofS: number;
  zone: DlzZone;
  inRange: boolean;
  locked: boolean;
}

export interface FlyoutInput {
  spec: MissileFlightSpec;
  launchAltM: number;
  launchSpeedMs: number;
  targetAltM: number;
  /** Target velocity along shooter->target line of sight (+ fleeing away, - closing head-on). */
  targetAwayMs: number;
  /** Simulated target turn load causing induced missile turn drag (0 for Rmax, >0 for Rne). */
  targetTurnG?: number;
  /** If set, simulate a cold 180-deg escape turn ramping target velocity to +evasiveEscapeMs over 4 s. */
  evasiveEscapeMs?: number;
  /** Enable BVR vertical lofting when spec.loft is defined. */
  loft?: boolean;
  /** Target slant range (m) to evaluate exact kinematic time-of-flight. */
  queryRangeM?: number;
  /** Optional ISA temperature offset in kelvin (0 = standard). */
  deltaT?: number;
}

export interface FlyoutResult {
  maxRangeM: number;
  tofS: number;
  reachesQuery: boolean;
}

/**
 * Integrates 2-D vertical-plane missile kinematics using the weapon's real motor thrust curve,
 * Mach drag polar, air density with altitude, propellant mass burn, and optional BVR lofting.
 */
export function simulateFlyout(inp: FlyoutInput): FlyoutResult {
  const { spec } = inp;
  const dt = spec.maxFlightS > 120 ? 0.5 : 0.25;
  const dryMass = Math.max(10, spec.launchMassKg - spec.propellantKg);
  const burnEndS = spec.boostTimeS + spec.sustainTimeS;
  const loftDurS = inp.loft && spec.loft
    ? Math.min(spec.maxFlightS * 0.35, Math.max(4, spec.boostTimeS + spec.sustainTimeS * 0.55))
    : 0;
  const loftRad = inp.loft && spec.loft ? clamp(spec.loft.apexAngleDeg * 0.72 * (Math.PI / 180), 0.08, 0.38) : 0;

  let t = 0;
  let v = Math.max(inp.launchSpeedMs, 60);
  let z = Math.max(30, inp.launchAltM);
  let x = 0;
  let massKg = spec.launchMassKg;
  let targetTravel = 0;
  let maxCovered = 0;
  let prevCovered = 0;
  let hitTofS: number | null = null;
  let endT = 0;

  const minCheckAfterS = Math.min(2.0, spec.boostTimeS + 0.5);
  const maxSteps = Math.ceil(spec.maxFlightS / dt) + 2;

  for (let step = 0; step < maxSteps && t < spec.maxFlightS; step++) {
    const air = atmosphere(z, inp.deltaT ?? 0);
    const mach = Math.max(0.1, v / Math.max(1, air.soundSpeed));
    const q = 0.5 * air.density * v * v;

    // Sustained turn drag only once target/missile enter maneuvering portion
    const manFactor = (inp.targetTurnG ?? 0) > 0 && t > 1.0 ? 1 : 0;
    const desiredTurnA = manFactor * (inp.targetTurnG ?? 0) * G0 * 1.25;
    const finLimit = Math.min(spec.maxG * G0, (spec.cnMax * q * spec.refAreaM2) / Math.max(1, massKg));
    const sideA = Math.min(desiredTurnA, finLimit);
    const cn = (massKg * sideA) / Math.max(q * spec.refAreaM2, 1e-6);
    const alpha = cn / Math.max(1, spec.cnAlphaPerRad);
    const cd = lookup(spec.cdMach, mach) + cn * alpha;
    const dragN = q * spec.refAreaM2 * cd;
    const { thrustN, burnKgS } = thrustAt(spec, t, air.delta);

    let gamma: number;
    if (loftDurS > 0 && t < loftDurS && z < 20_000) {
      gamma = loftRad;
    } else {
      const remHorizon = Math.max(3_500, (inp.queryRangeM ?? 22_000) - x);
      gamma = clamp(Math.atan2(inp.targetAltM - z, remHorizon), -0.34, 0.34);
    }

    const along = (thrustN - dragN) / Math.max(1, massKg) - G0 * Math.sin(gamma);
    v = Math.max(10, v + along * dt);
    const vHoriz = v * Math.cos(gamma);
    x += vHoriz * dt;
    z = Math.max(30, z + v * Math.sin(gamma) * dt);
    massKg = Math.max(dryMass, massKg - burnKgS * dt);
    t += dt;

    let curAwayMs = inp.targetAwayMs;
    if (inp.evasiveEscapeMs != null) {
      const blend = clamp(t / 4.0, 0, 1);
      curAwayMs = inp.targetAwayMs * (1 - blend) + inp.evasiveEscapeMs * blend;
    }
    targetTravel += curAwayMs * dt;
    const covered = x - targetTravel;
    if (covered > maxCovered) maxCovered = covered;

    if (inp.queryRangeM != null && hitTofS === null && covered >= inp.queryRangeM) {
      const denom = Math.max(1e-3, covered - prevCovered);
      const frac = clamp((inp.queryRangeM - prevCovered) / denom, 0, 1);
      hitTofS = t - dt + frac * dt;
    }
    prevCovered = covered;
    endT = t;

    if (t > minCheckAfterS && thrustN <= 0 && v < spec.minSpeedMs) break;
    if (t > burnEndS && curAwayMs > 0 && vHoriz <= curAwayMs && covered < maxCovered - 250) break;
  }

  return {
    maxRangeM: Math.max(0, maxCovered),
    tofS: hitTofS ?? endT,
    reachesQuery: hitTofS !== null,
  };
}

function seekerMaxCapM(w: WeaponSpec, radarMaxRangeM: number, aspectCos: number): number {
  const s = w.seeker;
  if (!s) return 120_000;
  if (w.class === 'aam-sarh') {
    const rCap = s.radar?.maxRangeM ?? radarMaxRangeM;
    return Math.min(rCap, Math.max(15_000, radarMaxRangeM));
  }
  if (w.class === 'aam-ir') {
    // All-aspect IR seekers see far longer on a hot tailpipe than a cool nose-on frontal aspect
    const rearFactor = clamp(1.0 + 0.35 * aspectCos, 0.72, 1.35);
    return Math.max(s.refRangeM * 1.45 * rearFactor, 8_000);
  }
  if (s.kind === 'tv') return Math.max(s.refRangeM * 1.3, 22_000);
  return s.radar?.maxRangeM ?? Math.max(s.refRangeM * 1.5, 45_000);
}

function classifyZone(rangeM: number, rMinM: number, rNeM: number, rMaxM: number): DlzZone {
  if (rangeM < rMinM) return 'min';
  if (rangeM <= rNeM) return 'ne';
  if (rangeM <= rMaxM) return 'max';
  return 'out';
}

export interface AaDlzInput {
  weapon: WeaponSpec;
  weaponLabel: string;
  shooterPos: Vec3;
  shooterVel: Vec3;
  targetPos: Vec3;
  targetVel: Vec3;
  radarMaxRangeM?: number;
  locked: boolean;
}

/** Computes a kinematic Air-to-Air DLZ bracket (`rMaxM`, `rNeM`, `rMinM`, `tofS`, `zone`). */
export function computeAaDlz(inp: AaDlzInput): DlzSnapshot {
  const { weapon } = inp;
  const to = sub(inp.targetPos, inp.shooterPos);
  const rangeM = Math.max(1, length(to));
  const toHat = { x: to.x / rangeM, y: to.y / rangeM, z: to.z / rangeM };
  const shooterAlongLos = dot(inp.shooterVel, toHat);
  const launchSpeedMs = Math.max(length(inp.shooterVel), Math.max(80, shooterAlongLos));
  const targetAwayMs = dot(inp.targetVel, toHat);
  const targetSpeedMs = length(inp.targetVel);
  // +1 tail-on chase, -1 head-on
  const aspectCos = targetSpeedMs > 1 ? dot(inp.targetVel, toHat) / targetSpeedMs : 0;

  if (!weapon.motor || !weapon.aero || !weapon.guidance) {
    const rMaxM = weapon.class === 'aam-sarh' ? 38_000 : 12_000;
    const rNeM = rMaxM * 0.45;
    const rMinM = 600;
    const zone = classifyZone(rangeM, rMinM, rNeM, rMaxM);
    return {
      weaponLabel: inp.weaponLabel,
      rangeM,
      rMaxM,
      rNeM,
      rMinM,
      tofS: rangeM / 600,
      zone,
      inRange: rangeM >= rMinM && rangeM <= rMaxM,
      locked: inp.locked,
    };
  }

  const spec = flightSpecOf(weapon);
  const capM = seekerMaxCapM(weapon, inp.radarMaxRangeM ?? 65_000, aspectCos);
  const useLoft = Boolean(spec.loft && rangeM >= spec.loft.minRangeM);

  const rMaxFly = simulateFlyout({
    spec,
    launchAltM: inp.shooterPos.z,
    launchSpeedMs,
    targetAltM: inp.targetPos.z,
    targetAwayMs,
    targetTurnG: 0,
    loft: Boolean(spec.loft),
  });

  const escapeMs = clamp(Math.max(targetSpeedMs, 290), 270, 410);
  const rNeFly = simulateFlyout({
    spec,
    launchAltM: inp.shooterPos.z,
    launchSpeedMs,
    targetAltM: inp.targetPos.z,
    targetAwayMs,
    targetTurnG: 4.5,
    evasiveEscapeMs: escapeMs,
    loft: Boolean(spec.loft),
  });

  const queryFly = simulateFlyout({
    spec,
    launchAltM: inp.shooterPos.z,
    launchSpeedMs,
    targetAltM: inp.targetPos.z,
    targetAwayMs,
    targetTurnG: 0,
    loft: useLoft,
    queryRangeM: rangeM,
  });

  const rMinM = Math.max(450, Math.round(launchSpeedMs * (weapon.fuze?.armingS ?? 0.8) * 1.4));
  const rMaxM = Math.max(rMinM + 1_000, Math.round(Math.min(rMaxFly.maxRangeM, capM)));
  const rNeM = Math.max(rMinM + 300, Math.min(Math.round(rMaxM * 0.78), Math.round(Math.min(rNeFly.maxRangeM, capM * 0.72))));
  const zone = classifyZone(rangeM, rMinM, rNeM, rMaxM);

  return {
    weaponLabel: inp.weaponLabel,
    rangeM,
    rMaxM,
    rNeM,
    rMinM,
    tofS: Math.max(0.5, queryFly.tofS),
    zone,
    inRange: rangeM >= rMinM && rangeM <= rMaxM,
    locked: inp.locked,
  };
}

export interface AgDlzInput {
  weapon: WeaponSpec;
  weaponLabel: string;
  shooterPos: Vec3;
  shooterVel: Vec3;
  targetPos: Vec3;
  targetVel?: Vec3;
  locked: boolean;
}

/** Computes a kinematic standoff Air-to-Ground / Anti-Ship / ARM DLZ bracket. */
export function computeAgDlz(inp: AgDlzInput): DlzSnapshot {
  const { weapon } = inp;
  const to = sub(inp.targetPos, inp.shooterPos);
  const rangeM = Math.max(1, length(to));
  const toHat = { x: to.x / rangeM, y: to.y / rangeM, z: to.z / rangeM };
  const launchSpeedMs = Math.max(length(inp.shooterVel), 120);
  const targetAwayMs = inp.targetVel ? dot(inp.targetVel, toHat) : 0;

  if (!weapon.motor || !weapon.aero || !weapon.guidance) {
    const rMaxM = 22_000;
    const rNeM = 15_500;
    const rMinM = 1_500;
    const zone = classifyZone(rangeM, rMinM, rNeM, rMaxM);
    return {
      weaponLabel: inp.weaponLabel,
      rangeM,
      rMaxM,
      rNeM,
      rMinM,
      tofS: rangeM / 320,
      zone,
      inRange: rangeM >= rMinM && rangeM <= rMaxM,
      locked: inp.locked,
    };
  }

  const spec = flightSpecOf(weapon);
  const capM = seekerMaxCapM(weapon, 110_000, 0);

  const rMaxFly = simulateFlyout({
    spec,
    launchAltM: inp.shooterPos.z,
    launchSpeedMs,
    targetAltM: inp.targetPos.z,
    targetAwayMs,
    targetTurnG: 0,
    loft: Boolean(spec.loft),
  });

  const rNeFly = simulateFlyout({
    spec,
    launchAltM: inp.shooterPos.z,
    launchSpeedMs,
    targetAltM: inp.targetPos.z,
    targetAwayMs: Math.max(targetAwayMs, weapon.class === 'ashm' ? 16 : 0),
    targetTurnG: weapon.class === 'ashm' ? 1.0 : 0.5,
    loft: Boolean(spec.loft),
  });

  const queryFly = simulateFlyout({
    spec,
    launchAltM: inp.shooterPos.z,
    launchSpeedMs,
    targetAltM: inp.targetPos.z,
    targetAwayMs,
    targetTurnG: 0,
    loft: Boolean(spec.loft && rangeM >= spec.loft.minRangeM),
    queryRangeM: rangeM,
  });

  const rMinM = weapon.class === 'agm-tv' ? 1_200 : 2_000;
  const rMaxM = Math.max(rMinM + 2_000, Math.round(Math.min(rMaxFly.maxRangeM, capM)));
  const rNeM = Math.max(rMinM + 500, Math.min(Math.round(rMaxM * 0.80), Math.round(rNeFly.maxRangeM * 0.82)));
  const zone = classifyZone(rangeM, rMinM, rNeM, rMaxM);

  return {
    weaponLabel: inp.weaponLabel,
    rangeM,
    rMaxM,
    rNeM,
    rMinM,
    tofS: Math.max(0.5, queryFly.tofS),
    zone,
    inRange: rangeM >= rMinM && rangeM <= rMaxM,
    locked: inp.locked,
  };
}
