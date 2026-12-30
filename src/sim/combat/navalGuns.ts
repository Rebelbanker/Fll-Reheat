import { jammingLossDb } from '../sensors/jamming';
import { DEG, add, clamp, cross, dot, length, normalize, qRotate, scale, sub, type Quat, type Vec3 } from '../vec';
import { atmosphere } from '../atmosphere';
import { K_OPTICAL, K_RADAR, lineOfSight, type LosTerrain } from '../sensors/lineOfSight';
import { daylightVisualFactor } from '../sensors/observe';
import { transmission, type AtmosphereField } from '../sensors/transmission';
import type { DamageSpec } from './damage';
import { shellVsJet } from './gun';
import type { GroundTarget } from './groundTargets';
import { closestApproach } from './missileFlight';

// Historically accurate 1986 Soviet Northern Fleet naval anti-aircraft artillery (AAA) & CIWS simulation.
// Every ship class in content/ground/targets.json carries its real 1986 deck gun & CIWS battery
// (caliber, mount count, muzzle velocity, effective AA range, radar vs optical fire control, burst doctrine,
// 3D turret slew rate limits, tracking rate dispersion, radar-vs-optical acquisition delay, Sky Shadow ECM &
// weather degradation, and IADS cold-surprise / Mach-1 acoustic arrival response times).
// Pure simulation module — zero Three.js or DOM imports.

export type NavalGunKind = 'dp-flak' | 'autocannon' | 'ciws';

export interface NavalGunMountSpec {
  /** Official Soviet weapon designation (e.g. 'AK-630', 'AK-130', 'AK-100', 'AK-726', 'AK-725', 'SM-5-1', 'V-11', 'ZIF-31B', '2M-3M'). */
  weapon: string;
  caliberMm: number;
  kind: NavalGunKind;
  /** Number of mounts fitted on this ship class in 1986. */
  mounts: number;
  /** Muzzle velocity (m/s). */
  muzzleVelMs: number;
  /** Effective anti-aircraft slant range (m). */
  maxRangeM: number;
  /** Minimum slant range (m). */
  minRangeM: number;
  /** Maximum anti-aircraft engagement altitude (m). */
  maxAltM: number;
  /** Radar fire-control guided (tighter lead, faster acquisition) vs optical director. */
  radarGuided: boolean;
  /** Time between visual tracer salvos / flak rounds per active mount (s). */
  salvoIntervalS: number;
  /** Burst length (s) before mandatory cooling / re-lay pause. */
  burstDurationS: number;
  /** Cooling / tracking pause between bursts (s). */
  cooldownS: number;
  /** Angular dispersion (radians, 1-sigma) on ballistic lead solution. */
  spreadRad: number;
  /** Proximity-fuze burst radius (m) for DP flak shells (0 for direct-impact autocannon/CIWS). */
  flakRadiusM: number;
  /** Can engage incoming bombs / anti-ship missiles inside CIWS range. */
  antiOrdnance: boolean;
  /** Damage points per direct hit / close proximity burst. */
  damagePoints: number;
  /** Physical turret/mount angular traverse limit (deg/s). */
  maxSlewDegS: number;
  /** Steady fire-control tracking rate above which lead dispersion grows quadratically (deg/s). */
  trackRateDegS: number;
  /** Baseline continuous-LOS time required for an alerted director to settle lock (s). */
  acquireTimeS: number;
  /** Detection to first fire on a new aircraft, the same at every difficulty. The director tracks from well outside gun range. */
  reactionTimeS: number;
  /** Extra crew/director reaction delay when unalerted by IADS radar or prior gunfire (s). */
  surpriseDelayS: number;
}

export interface ShipGunProfile {
  shipClass: string;
  /** Short historical fire-control summary (used in briefing / tests / telemetry). */
  summary: string;
  batteries: ReadonlyArray<NavalGunMountSpec>;
}

const AK_130: Omit<NavalGunMountSpec, 'mounts'> = {
  weapon: 'AK-130',
  caliberMm: 130,
  kind: 'dp-flak',
  muzzleVelMs: 850,
  maxRangeM: 12_000,
  minRangeM: 700,
  maxAltM: 9_000,
  radarGuided: true, // MR-184 Lev-218 Kite Screech
  salvoIntervalS: 1.05,
  burstDurationS: 5.5,
  cooldownS: 3.5,
  spreadRad: 0.016,
  flakRadiusM: 20,
  antiOrdnance: false,
  damagePoints: 34,
  maxSlewDegS: 25,
  trackRateDegS: 18,
  reactionTimeS: 12,
  acquireTimeS: 2.2,
  surpriseDelayS: 3.0,
};

const AK_100: Omit<NavalGunMountSpec, 'mounts'> = {
  weapon: 'AK-100',
  caliberMm: 100,
  kind: 'dp-flak',
  muzzleVelMs: 880,
  maxRangeM: 10_000,
  minRangeM: 600,
  maxAltM: 8_000,
  radarGuided: true, // MR-145 Lev-114 Kite Screech
  salvoIntervalS: 1.15,
  burstDurationS: 5.0,
  cooldownS: 3.2,
  spreadRad: 0.017,
  flakRadiusM: 16,
  antiOrdnance: false,
  damagePoints: 26,
  maxSlewDegS: 30,
  trackRateDegS: 22,
  reactionTimeS: 12,
  acquireTimeS: 2.0,
  surpriseDelayS: 3.0,
};

const SM_5_1: Omit<NavalGunMountSpec, 'mounts'> = {
  weapon: 'SM-5-1',
  caliberMm: 100,
  kind: 'dp-flak',
  muzzleVelMs: 900,
  maxRangeM: 10_000,
  minRangeM: 800,
  maxAltM: 8_500,
  radarGuided: true, // SPN-500 / Yakor-M2 Egg Cup
  salvoIntervalS: 1.8,
  burstDurationS: 6.0,
  cooldownS: 4.0,
  spreadRad: 0.028, // 1950s electromechanical director
  flakRadiusM: 15,
  antiOrdnance: false,
  damagePoints: 25,
  maxSlewDegS: 18,
  trackRateDegS: 14,
  reactionTimeS: 14,
  acquireTimeS: 3.0,
  surpriseDelayS: 4.5,
};

const AK_726: Omit<NavalGunMountSpec, 'mounts'> = {
  weapon: 'AK-726',
  caliberMm: 76.2,
  kind: 'dp-flak',
  muzzleVelMs: 980,
  maxRangeM: 10_000,
  minRangeM: 500,
  maxAltM: 7_500,
  radarGuided: true, // MR-105 Turel Owl Screech
  salvoIntervalS: 0.72,
  burstDurationS: 4.5,
  cooldownS: 3.8,
  spreadRad: 0.019,
  flakRadiusM: 12,
  antiOrdnance: false,
  damagePoints: 18,
  maxSlewDegS: 35,
  trackRateDegS: 24,
  reactionTimeS: 12,
  acquireTimeS: 1.9,
  surpriseDelayS: 3.0,
};

const AK_725: Omit<NavalGunMountSpec, 'mounts'> = {
  weapon: 'AK-725',
  caliberMm: 57,
  kind: 'dp-flak',
  muzzleVelMs: 1020,
  maxRangeM: 6_500,
  minRangeM: 350,
  maxAltM: 5_500,
  radarGuided: true, // MR-103 Bars Muff Cob
  salvoIntervalS: 0.42,
  burstDurationS: 4.0,
  cooldownS: 3.2,
  spreadRad: 0.021,
  flakRadiusM: 8,
  antiOrdnance: false,
  damagePoints: 14,
  maxSlewDegS: 40,
  trackRateDegS: 26,
  reactionTimeS: 12,
  acquireTimeS: 1.8,
  surpriseDelayS: 3.0,
};

const ZIF_31B: Omit<NavalGunMountSpec, 'mounts'> = {
  weapon: 'ZIF-31B',
  caliberMm: 57,
  kind: 'autocannon',
  muzzleVelMs: 1000,
  maxRangeM: 5_500,
  minRangeM: 300,
  maxAltM: 4_500,
  radarGuided: false, // optical only on Project 1171 Alligator
  salvoIntervalS: 0.55,
  burstDurationS: 3.8,
  cooldownS: 3.5,
  spreadRad: 0.032,
  flakRadiusM: 6,
  antiOrdnance: false,
  damagePoints: 13,
  maxSlewDegS: 28,
  trackRateDegS: 16,
  reactionTimeS: 12,
  acquireTimeS: 3.2,
  surpriseDelayS: 4.5,
};

const V_11: Omit<NavalGunMountSpec, 'mounts'> = {
  weapon: 'V-11',
  caliberMm: 37,
  kind: 'autocannon',
  muzzleVelMs: 880,
  maxRangeM: 4_000,
  minRangeM: 200,
  maxAltM: 3_500,
  radarGuided: false, // optical twin 37mm mounts on Sverdlov-class Murmansk
  salvoIntervalS: 0.22,
  burstDurationS: 3.2,
  cooldownS: 2.8,
  spreadRad: 0.034,
  flakRadiusM: 0,
  antiOrdnance: false,
  damagePoints: 9,
  maxSlewDegS: 32,
  trackRateDegS: 18,
  reactionTimeS: 8,
  acquireTimeS: 3.0,
  surpriseDelayS: 4.5,
};

const M_2M3M: Omit<NavalGunMountSpec, 'mounts'> = {
  weapon: '2M-3M',
  caliberMm: 25,
  kind: 'autocannon',
  muzzleVelMs: 890,
  maxRangeM: 2_500,
  minRangeM: 150,
  maxAltM: 2_200,
  radarGuided: false,
  salvoIntervalS: 0.2,
  burstDurationS: 2.8,
  cooldownS: 3.0,
  spreadRad: 0.036,
  flakRadiusM: 0,
  antiOrdnance: false,
  damagePoints: 7,
  maxSlewDegS: 40,
  trackRateDegS: 20,
  reactionTimeS: 8,
  acquireTimeS: 2.8,
  surpriseDelayS: 4.5,
};

const AK_630: Omit<NavalGunMountSpec, 'mounts'> = {
  weapon: 'AK-630',
  caliberMm: 30,
  kind: 'ciws',
  muzzleVelMs: 890,
  maxRangeM: 4_000,
  minRangeM: 180,
  maxAltM: 3_500,
  radarGuided: true, // MR-123 Vympel Bass Tilt
  salvoIntervalS: 0.09,
  burstDurationS: 2.2,
  cooldownS: 2.6,
  spreadRad: 0.015,
  flakRadiusM: 0,
  antiOrdnance: true,
  damagePoints: 8,
  maxSlewDegS: 70,
  trackRateDegS: 42,
  reactionTimeS: 8,
  acquireTimeS: 1.1,
  surpriseDelayS: 2.2,
};

/** Soviet ZSU-23-4 Shilka quad 23mm AZP-23 radar-guided SPAAG (1RL33 Gun Dish). */
const AZP_23_SHILKA: Omit<NavalGunMountSpec, 'mounts'> = {
  weapon: 'AZP-23 Shilka',
  caliberMm: 23,
  kind: 'autocannon',
  muzzleVelMs: 970,
  maxRangeM: 2_600,
  minRangeM: 120,
  maxAltM: 2_000,
  radarGuided: true, // 1RL33 Gun Dish
  salvoIntervalS: 0.085,
  burstDurationS: 2.0,
  cooldownS: 2.4,
  spreadRad: 0.017,
  flakRadiusM: 0,
  antiOrdnance: false,
  damagePoints: 6,
  maxSlewDegS: 60,
  trackRateDegS: 34,
  reactionTimeS: 20,
  acquireTimeS: 1.5,
  surpriseDelayS: 3.5,
};

/** Twin ZU-23 on a paratroop BTR-ZD: the Shilka's gun with two barrels, aimed by eye. */
const ZU_23: Omit<NavalGunMountSpec, 'mounts'> = {
  ...AZP_23_SHILKA,
  weapon: 'ZU-23',
  maxRangeM: 2_500,
  maxAltM: 1_500,
  radarGuided: false,
  salvoIntervalS: 0.17,
  cooldownS: 3.0,
  spreadRad: 0.024,
};

/** NATO M163 VADS 20mm M61 Vulcan SPAAG (optical lead + range-only AN/VPS-2 radar). */
const M163_VADS_20MM: Omit<NavalGunMountSpec, 'mounts'> = {
  weapon: 'M61 Vulcan 20mm (VADS)',
  caliberMm: 20,
  kind: 'autocannon',
  muzzleVelMs: 1030,
  maxRangeM: 2_200,
  minRangeM: 120,
  maxAltM: 1_600,
  radarGuided: false,
  salvoIntervalS: 0.08,
  burstDurationS: 1.8,
  cooldownS: 2.2,
  spreadRad: 0.019,
  flakRadiusM: 0,
  antiOrdnance: false,
  damagePoints: 5,
  maxSlewDegS: 75,
  trackRateDegS: 45,
  reactionTimeS: 8,
  acquireTimeS: 1.4,
  surpriseDelayS: 2.5,
};

/** Land-based AAA / SPAAG gun profiles (Soviet & NATO) stepped alongside warship batteries. */
export const GROUND_AAA_PROFILES: Readonly<Record<string, ShipGunProfile>> = {
  'zsu-23-4': {
    shipClass: 'ZSU-23-4 Shilka SPAAG',
    summary: '4x 23mm AZP-23 autocannon (1RL33 Gun Dish radar)',
    batteries: [{ ...AZP_23_SHILKA, mounts: 1 }],
  },
  'btr-zd': {
    shipClass: 'BTR-ZD with ZU-23',
    summary: '2x 23mm ZU-23 autocannon (optical sight)',
    batteries: [{ ...ZU_23, mounts: 1 }],
  },
  'm163-vads': {
    shipClass: 'M163 VADS 20mm SPAAG',
    summary: '1x6 20mm M61 Vulcan rotary cannon (optical / range-only AN/VPS-2)',
    batteries: [{ ...M163_VADS_20MM, mounts: 1 }],
  },
};

/** Researched 1986 Northern Fleet naval gun & CIWS suites for all 14 ship classes in content/ground/targets.json. */
export const NAVAL_GUN_PROFILES: Readonly<Record<string, ShipGunProfile>> = {
  'ship-kirov': {
    shipClass: 'Kirov-class (Proj. 1144)',
    summary: '2x1 100mm AK-100 + 8x6 30mm AK-630 CIWS (MR-145 / Bass Tilt)',
    batteries: [
      { ...AK_100, mounts: 2 },
      { ...AK_630, mounts: 8 },
    ],
  },
  'ship-kiev': {
    shipClass: 'Kiev-class (Proj. 1143)',
    summary: '2x2 76.2mm AK-726 + 8x6 30mm AK-630 CIWS (Owl Screech / Bass Tilt)',
    batteries: [
      { ...AK_726, mounts: 2 },
      { ...AK_630, mounts: 8 },
    ],
  },
  'ship-slava': {
    shipClass: 'Slava-class (Proj. 1164)',
    summary: '1x2 130mm AK-130 + 6x6 30mm AK-630 CIWS (Kite Screech / Bass Tilt)',
    batteries: [
      { ...AK_130, mounts: 1 },
      { ...AK_630, mounts: 6 },
    ],
  },
  'ship-kresta2': {
    shipClass: 'Kresta II-class (Proj. 1134A)',
    summary: '2x2 57mm AK-725 + 4x6 30mm AK-630 CIWS (Muff Cob / Bass Tilt)',
    batteries: [
      { ...AK_725, mounts: 2 },
      { ...AK_630, mounts: 4 },
    ],
  },
  'ship-sverdlov': {
    shipClass: 'Sverdlov-class (Proj. 68bis Murmansk)',
    summary: '6x2 100mm SM-5-1 DP + 16x2 37mm V-11 optical AA (no CIWS)',
    batteries: [
      { ...SM_5_1, mounts: 6 },
      { ...V_11, mounts: 16 },
    ],
  },
  'ship-sovremenny': {
    shipClass: 'Sovremenny-class (Proj. 956)',
    summary: '2x2 130mm AK-130 + 4x6 30mm AK-630 CIWS (MR-184 / Bass Tilt)',
    batteries: [
      { ...AK_130, mounts: 2 },
      { ...AK_630, mounts: 4 },
    ],
  },
  'ship-udaloy': {
    shipClass: 'Udaloy-class (Proj. 1155)',
    summary: '2x1 100mm AK-100 + 4x6 30mm AK-630 CIWS (Kite Screech / Bass Tilt)',
    batteries: [
      { ...AK_100, mounts: 2 },
      { ...AK_630, mounts: 4 },
    ],
  },
  'ship-kashin': {
    shipClass: 'Kashin-class (Proj. 61M)',
    summary: '2x2 76.2mm AK-726 + 4x6 30mm AK-630 CIWS (Owl Screech / Bass Tilt)',
    batteries: [
      { ...AK_726, mounts: 2 },
      { ...AK_630, mounts: 4 },
    ],
  },
  'ship-krivak': {
    shipClass: 'Krivak I/II-class (Proj. 1135)',
    summary: '2x2 76.2mm AK-726 aft superfiring DP (no AK-630 CIWS)',
    batteries: [
      { ...AK_726, mounts: 2 },
    ],
  },
  'ship-alligator': {
    shipClass: 'Alligator-class LST (Proj. 1171)',
    summary: '1x2 57mm ZIF-31B + 2x2 25mm 2M-3M optical AA',
    batteries: [
      { ...ZIF_31B, mounts: 1 },
      { ...M_2M3M, mounts: 2 },
    ],
  },
  'ship-ropucha': {
    shipClass: 'Ropucha-class LST (Proj. 775)',
    summary: '2x2 57mm AK-725 DP (MR-103 Bars Muff Cob radar)',
    batteries: [
      { ...AK_725, mounts: 2 },
    ],
  },
  'ship-aist': {
    shipClass: 'Aist-class Assault Hovercraft (Proj. 1232.1)',
    summary: '2x2 30mm AK-230 radar/optical autocannons (MR-104 Drum Tilt)',
    batteries: [
      {
        ...AK_630,
        weapon: 'AK-230',
        kind: 'autocannon',
        antiOrdnance: false,
        salvoIntervalS: 0.14,
        maxSlewDegS: 50,
        trackRateDegS: 30,
        acquireTimeS: 1.6,
        reactionTimeS: 10,
        surpriseDelayS: 3.0,
        mounts: 2,
      },
    ],
  },
  'ship-ondatra': {
    shipClass: 'Ondatra-class Beach Landing Craft (Proj. 1176)',
    summary: 'Unarmed beaching LCM (small arms / MANPADS only)',
    batteries: [],
  },
  'ship-balzam': {
    shipClass: 'Balzam-class SIGINT AGI (Proj. 1826)',
    summary: '1x6 30mm AK-630 CIWS self-defense mount',
    batteries: [
      { ...AK_630, mounts: 1 },
    ],
  },
  'ship-chilikin': {
    shipClass: 'Boris Chilikin-class Oiler (Proj. 1559V)',
    summary: 'Unarmed fleet replenishment oiler (1986 configuration)',
    batteries: [],
  },
  'ship-roro': {
    shipClass: 'Mobilized MMP Arctic Ro-Ro Transport',
    summary: 'Unarmed merchant transport vessel',
    batteries: [],
  },
};

export interface NavalProjectile {
  id: number;
  shipUid: string;
  faction?: 'soviet' | 'nato';
  weapon: string;
  kind: NavalGunKind;
  caliberMm: number;
  pos: Vec3;
  vel: Vec3;
  ageS: number;
  maxLifeS: number;
  /** Proximity burst distance for DP flak (0 for direct-impact autocannon/CIWS). */
  flakRadiusM: number;
  damagePoints: number;
  /** Target ordnance ID if fired by CIWS against an incoming bomb/missile. */
  targetOrdnanceId?: string;
}

export interface FlakBurstEvent {
  id: number;
  pos: Vec3;
  caliberMm: number;
  weapon: string;
  shipUid: string;
  ageS: number;
  maxAgeS: number;
}

export interface NavalHitDetail {
  targetId: string;
  weapon: string;
  shipUid: string;
  caliberMm: number;
  damagePoints: number;
  kind: 'direct' | 'flak';
  pos: Vec3;
  prevPos: Vec3;
  vel: Vec3;
  flakRadiusM: number;
}

export interface AaaSpotReport {
  sourceUid: string;
  sourceName: string;
  sourceTypeId: string;
  faction: 'soviet' | 'nato';
  sourcePos: Vec3;
  targetId: string;
  targetPos: Vec3;
  targetVel: Vec3;
  isPlayer: boolean;
  radarGuided: boolean;
}

export interface NavalFireOutcome {
  playerHits: NavalHitDetail[];
  aiHits: NavalHitDetail[];
  interceptedOrdnanceIds: string[];
  /** Brief AAA / SPAAG visual or radar spot reports emitted for delayed, coarse GCI fighter vectoring. */
  spottedContacts: AaaSpotReport[];
  newShots: number;
  newBursts: number;
}

export interface AaaThreatCue {
  sourceUid: string;
  sourcePos: Vec3;
  sourceName: string;
  /** Distance from target to the gun emitter (m). */
  rangeM: number;
  /** True if radar-guided AAA (e.g. ZSU-23-4 Gun Dish / shipboard fire control) is actively tracking this target. */
  radarLocked: boolean;
  /** True if flak bursts or live hostile AAA shells are currently passing near this target. */
  underFire: boolean;
}

/** Instantaneous line-of-sight angular crossing rate (deg/s) of a target relative to an origin. */
export function computeCrossingRateDegS(origin: Vec3, targetPos: Vec3, targetVel: Vec3): number {
  const rel = sub(targetPos, origin);
  const r = length(rel);
  if (r < 1) return 0;
  const u = scale(rel, 1 / r);
  const vRad = dot(targetVel, u);
  const vPerp = sub(targetVel, scale(u, vRad));
  return (length(vPerp) / r) / DEG;
}

/**
 * Advance acoustic warning range (m) at which an unalerted AAA crew hears an approaching jet ahead
 * of its arrival. Subsonic jets telegraph engine noise up to 4 km out; near/above Mach 1 the acoustic
 * wave lags behind the nose so unalerted crews receive zero advance warning ahead of overhead passage.
 */
export function acousticWarningRangeM(mach: number): number {
  if (mach <= 0.72) return 4_000;
  if (mach >= 0.92) return 0;
  return 4_000 * (1 - (mach - 0.72) / 0.20);
}

/** A friendly or civilian ship is kept this far clear of a shell's possible path (m). */
const SAFE_MARGIN_M = 30;
const ZERO_WIND: Vec3 = { x: 0, y: 0, z: 0 };

/**
 * Sea-level quadratic aerodynamic drag coefficient k (m⁻¹) for an AAA/CIWS/flak shell of diameter `caliberMm`.
 * Calibrated to `SHELL_DRAG_PER_M` (4.3e-4 m⁻¹) at 23 mm (`gun.ts`) and scaled inversely with caliber (~d⁻¹·¹⁵)
 * so light 20–30 mm rounds decelerate steeply past 1.5–2 km while heavy 100–130 mm DP shells retain velocity.
 */
export function aaaShellDragPerM(caliberMm: number): number {
  const d = clamp(caliberMm, 12, 200);
  return 4.3e-4 * Math.pow(23 / d, 1.15);
}

/** Integrate an AAA shell along `dir` for `tof` seconds with altitude air-density drag, wind drift, and gravity. */
function traceAaaShell(
  origin: Vec3,
  dir: Vec3,
  muzzleVelMs: number,
  k0: number,
  tof: number,
  deltaT: number,
  wind: Vec3,
  steps = 8,
): { pos: Vec3; vel: Vec3 } {
  const h = tof / steps;
  let px = origin.x, py = origin.y, pz = origin.z;
  let vx = dir.x * muzzleVelMs, vy = dir.y * muzzleVelMs, vz = dir.z * muzzleVelMs;
  for (let i = 0; i < steps; i++) {
    const s1 = atmosphere(pz, deltaT).sigma;
    const rx1 = vx - wind.x, ry1 = vy - wind.y, rz1 = vz - wind.z;
    const d1 = k0 * s1 * Math.hypot(rx1, ry1, rz1);
    const ax1 = -d1 * rx1, ay1 = -d1 * ry1, az1 = -9.81 - d1 * rz1;

    const mx = vx + 0.5 * ax1 * h, my = vy + 0.5 * ay1 * h, mz = vz + 0.5 * az1 * h;
    const s2 = atmosphere(pz + 0.5 * vz * h, deltaT).sigma;
    const rx2 = mx - wind.x, ry2 = my - wind.y, rz2 = mz - wind.z;
    const d2 = k0 * s2 * Math.hypot(rx2, ry2, rz2);
    const ax2 = -d2 * rx2, ay2 = -d2 * ry2, az2 = -9.81 - d2 * rz2;

    px += mx * h; py += my * h; pz += mz * h;
    vx += ax2 * h; vy += ay2 * h; vz += az2 * h;
  }
  return { pos: { x: px, y: py, z: pz }, vel: { x: vx, y: vy, z: vz } };
}

/**
 * Solve drag-, altitude-density-, wind-, and gravity-compensated ballistic lead for an AAA/CIWS/flak battery.
 * Uses a 2-pass analytical drag/Didion-drift initial guess refined by 4 RK2 midpoint shoot-and-correct passes.
 */
export function solveAaaBallisticLead(
  origin: Vec3,
  targetPos: Vec3,
  targetVel: Vec3,
  muzzleVelMs: number,
  caliberMm: number,
  deltaT = 0,
  wind: Vec3 = ZERO_WIND,
  maxTofS = 22,
): { dir: Vec3; tof: number } {
  const k0 = aaaShellDragPerM(caliberMm);
  const v0 = Math.max(50, muzzleVelMs);
  let tof = clamp(length(sub(targetPos, origin)) / v0, 0.05, maxTofS);
  let aim: Vec3 = { ...targetPos };

  for (let i = 0; i < 2; i++) {
    const px = targetPos.x + targetVel.x * tof;
    const py = targetPos.y + targetVel.y * tof;
    const pz = targetPos.z + targetVel.z * tof;
    const sm = atmosphere(0.5 * (origin.z + pz), deltaT).sigma;
    const k = k0 * sm;
    const dist = Math.hypot(px - origin.x, py - origin.y, pz - origin.z);
    const kr = Math.min(k * dist, 3.0);
    tof = clamp(kr > 1e-4 ? (Math.exp(kr) - 1) / (k * v0) : dist / v0, 0.05, maxTofS);
    const u = k * v0 * tof;
    const dropFactor = u > 1e-4 ? (0.5 + (u - Math.log(1 + u)) / (u * u)) : (1 - u / 3);
    const sLag = u > 1e-4 ? (tof - Math.log(1 + u) / (k * v0)) : 0;
    aim = {
      x: px - wind.x * sLag,
      y: py - wind.y * sLag,
      z: pz - wind.z * sLag + 0.5 * 9.81 * tof * tof * dropFactor,
    };
  }

  for (let pass = 0; pass < 4; pass++) {
    const toAim = sub(aim, origin);
    const dLen = Math.max(1e-3, length(toAim));
    const dir = scale(toAim, 1 / dLen);
    const end = traceAaaShell(origin, dir, v0, k0, tof, deltaT, wind, 8);
    const tx = targetPos.x + targetVel.x * tof;
    const ty = targetPos.y + targetVel.y * tof;
    const tz = targetPos.z + targetVel.z * tof;
    const ex = tx - end.pos.x, ey = ty - end.pos.y, ez = tz - end.pos.z;
    const rvx = end.vel.x - targetVel.x, rvy = end.vel.y - targetVel.y, rvz = end.vel.z - targetVel.z;
    const sx = end.pos.x - origin.x, sy = end.pos.y - origin.y, sz = end.pos.z - origin.z;
    const sLen = Math.max(1, Math.hypot(sx, sy, sz));
    const ux = sx / sLen, uy = sy / sLen, uz = sz / sLen;
    const vAlong = rvx * ux + rvy * uy + rvz * uz;
    const errAlong = ex * ux + ey * uy + ez * uz;
    const dtCorr = Math.abs(vAlong) > 40 ? clamp(errAlong / vAlong, -tof * 0.4, tof * 0.5) : 0;
    tof = clamp(tof + dtCorr, 0.05, maxTofS);
    const rx = ex - rvx * dtCorr, ry = ey - rvy * dtCorr, rz = ez - rvz * dtCorr;
    const gain = dLen / sLen;
    aim = { x: aim.x + rx * gain, y: aim.y + ry * gain, z: aim.z + rz * gain };
  }

  return { dir: normalize(sub(aim, origin)), tof };
}

/**
 * Whether shells fired from `origin` along `dir` could reach another ship on their way out, past the target and down to the sea.
 * Real fire control has the same rule: a mount holds fire while one of its own side is in the way.
 */
export function shipInLineOfFire(
  origin: Vec3, dir: Vec3, muzzleVelMs: number, lifeS: number, spreadRad: number, burstM: number,
  shooterUid: string, ships: ReadonlyArray<GroundTarget>, caliberMm = 0,
): boolean {
  const horiz = Math.hypot(dir.x, dir.y);
  if (horiz < 0.05) return false; // straight up
  const ux = dir.x / horiz, uy = dir.y / horiz, slope = dir.z / horiz, vh = muzzleVelMs * horiz;
  const k = caliberMm > 0 ? aaaShellDragPerM(caliberMm) : 0;
  const reachM = k > 1e-6 ? Math.log(1 + k * vh * lifeS) / k : vh * lifeS;
  for (const s of ships) {
    if (s.uid === shooterUid || s.destroyed || s.type.kind !== 'ship' || s.type.faction === 'nato') continue;
    const dx = s.pos.x - origin.x, dy = s.pos.y - origin.y;
    const halfL = s.type.sizeM[0] / 2, halfB = s.type.sizeM[1] / 2;
    const along = dx * ux + dy * uy;
    if (along < -halfL || along - halfL > reachM + burstM) continue;
    // The hull's half extent across and along the line of fire.
    const fwd = Math.abs(Math.sin(s.headingRad) * ux + Math.cos(s.headingRad) * uy);
    const side = Math.sqrt(Math.max(0, 1 - fwd * fwd));
    const halfAcross = halfL * side + halfB * fwd, halfAlong = halfL * fwd + halfB * side;
    const near = Math.max(0, along - halfAlong), far = Math.min(reachM, along + halfAlong);
    if (Math.abs(dx * uy - dy * ux) > halfAcross + SAFE_MARGIN_M + burstM + far * spreadRad * Math.SQRT2) continue;
    // Highest and lowest a shell can be as it passes: over the masts, or already in the sea, is safe.
    const drop = (m: number): number => {
      if (k <= 1e-6) return 0.5 * 9.81 * (m / vh) ** 2;
      const t = (Math.exp(Math.min(k * m, 4)) - 1) / (k * vh);
      const u = k * vh * t;
      const factor = u > 1e-4 ? (0.5 + (u - Math.log(1 + u)) / (u * u)) : (1 - u / 3);
      return 0.5 * 9.81 * t * t * factor;
    };
    const highest = origin.z + near * (slope + 1.5 * spreadRad) - drop(near);
    const lowest = Math.min(origin.z + near * (slope - 1.5 * spreadRad) - drop(near), origin.z + far * (slope - 1.5 * spreadRad) - drop(far));
    if (highest > 0 && lowest < s.pos.z + s.type.sizeM[2] + 10 + burstM) return true;
  }
  return false;
}

function slewDirection(cur: Vec3, target: Vec3, maxStepRad: number): Vec3 {
  const a = normalize(cur);
  const b = normalize(target);
  const d = clamp(dot(a, b), -1, 1);
  const ang = Math.acos(d);
  if (ang <= maxStepRad || ang < 1e-6) return b;
  const f = Math.min(1, maxStepRad / ang);
  if (ang > Math.PI - 1e-4) {
    const up: Vec3 = Math.abs(a.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
    const ortho = normalize(cross(a, up));
    return normalize(add(scale(a, Math.cos(maxStepRad)), scale(ortho, Math.sin(maxStepRad))));
  }
  const sinAng = Math.sin(ang);
  const w0 = Math.sin((1 - f) * ang) / sinAng;
  const w1 = Math.sin(f * ang) / sinAng;
  return normalize(add(scale(a, w0), scale(b, w1)));
}

interface BatteryRuntime {
  burstLeftS: number;
  cooldownLeftS: number;
  shotTimerS: number;
  targetId: string | null;
  wakeS: number;
  acquireS: number;
  lostS: number;
  aimDir: Vec3 | null;
  lastSlewLagDeg: number;
  lastOmegaDegS: number;
  lastAcquireRequiredS: number;
  /** How long the director has held each aircraft, seconds, and how long since it last saw it. */
  track: Map<string, { s: number; lostS: number }>;
  trackCheckS: number;
}

/** A radar director works targets out to this many times its gun range (at least 8 km); an optical one to 6 km. Estimated. */
export const GUN_TRACK_RANGE_FACTOR = 3;
export const OPTICAL_TRACK_RANGE_M = 6_000;
/** The director keeps its solution through a break in sight this long. */
const TRACK_MEMORY_S = 3;
const TRACK_STEP_S = 0.5;

export interface NavalThreatTarget {
  id?: string;
  pos: Vec3;
  vel: Vec3;
  /** Normal load factor (G) — hard maneuvering increases AAA ballistic lead error. */
  nz: number;
  alive: boolean;
  /** Optional body attitude + 3D damage boxes for exact swept ray-box intersections. */
  q?: Quat;
  team?: 'blue' | 'red';
  damageSpec?: DamageSpec;
  /** Strength of its jammer while switched on (dB), which slows and spreads radar-guided guns. */
  ecmDb?: number;
}

export interface NavalGunStepOptions {
  air?: AtmosphereField | null;
  /**
   * Confirmed Soviet IADS radar tracks (EWR, warship surveillance radars, MiG-31/A-50).
   * Providing this array enables unalerted cold-surprise physics; omitting it defaults units to alerted action-stations.
   */
  cuedTargets?: ReadonlyArray<{ targetId: string; pos: Vec3; branch?: 'vmf' | 'pvo' | 'army' }>;
  /** Recent combat/explosion/SAM launch positions that immediately alert AAA crews within 18 km. */
  alertSources?: ReadonlyArray<Vec3>;
  /** NATO IADS/AWACS cued Soviet targets passed into `NavalGunSystem.step()` for `m163-vads` crew alerting. */
  natoCuedTargets?: ReadonlyArray<{ targetId: string; pos: Vec3 }>;
  /** World sun direction vector so optical AAA/SPAAG mounts degrade realistically at twilight/night. */
  sunDir?: Vec3;
  /** Optional local wind field for aerodynamic shell drag and wind drift. */
  windAt?: (p: Vec3, t: number) => Vec3;
  /** Surface temperature offset (K) for air density (`atmosphere(alt, deltaT).sigma`). */
  deltaT?: number;
  /** Simulation time (s) passed to `windAt`. */
  timeS?: number;
}

export interface BatteryDiagnosticState {
  targetId: string | null;
  acquireS: number;
  acquireRequiredS: number;
  aimDir: Vec3 | null;
  slewLagDeg: number;
  omegaDegS: number;
  alerted: boolean;
  alertLeftS: number;
}

export interface IncomingOrdnance {
  id: string;
  pos: Vec3;
  vel: Vec3;
  /**
   * When true, AK-630 CIWS fires live visual tracers at this ordnance without rolling a duplicate
   * kill check (used for anti-ship missiles whose terminal CIWS/chaff defense is authoritatively
   * resolved in Engagement.stepMissile with channel saturation, sea clutter & ECM).
   */
  visualCiwsOnly?: boolean;
}

const MAX_PROJECTILES = 220;
const MAX_BURSTS = 48;

export class NavalGunSystem {
  readonly projectiles: NavalProjectile[] = [];
  readonly bursts: FlakBurstEvent[] = [];
  private readonly runtime = new Map<string, BatteryRuntime>();
  private readonly unitAlertS = new Map<string, number>();
  private readonly spotCooldownS = new Map<string, number>();
  private readonly activeRadarLockedMap = new Map<string, Set<string>>();
  private nextId = 1;
  private rngState = 0x51a7_9f23;

  /** UIDs of radar-guided AAA/SPAAG units (e.g. ZSU-23-4 Gun Dish) actively tracking `targetId`. */
  activeRadarLockUids(targetId = 'me'): Set<string> {
    return new Set(this.activeRadarLockedMap.get(targetId));
  }

  /** Fast check to skip per-target AAA cue queries when no gun battery has active locks, shells, or bursts. */
  hasActiveFire(): boolean {
    return this.projectiles.length > 0 || this.bursts.length > 0 || this.activeRadarLockedMap.size > 0;
  }

  /**
   * Read-only query returning active hostile AAA/flak threats tracking or firing near `pos`.
   * Used by friendly and Soviet AI pilots to jink out-of-plane and exit lethal AAA/SPAAG envelopes.
   */
  activeAaaThreatsFor(targetId: string, pos: Vec3, ground: ReadonlyArray<GroundTarget>, team: 'blue' | 'red' = 'blue'): AaaThreatCue[] {
    const lockedSet = this.activeRadarLockedMap.get(targetId);
    const byUid = new Map<string, { gt: GroundTarget; radarLocked: boolean; underFire: boolean }>();
    const groundByUid = new Map<string, GroundTarget>();
    for (const g of ground) {
      if (g.destroyed) continue;
      const hostileGun = team === 'blue'
        ? (g.type.faction !== 'nato' && g.type.faction !== 'neutral')
        : g.type.faction === 'nato';
      if (hostileGun) groundByUid.set(g.uid, g);
    }

    const ensureEntry = (gt: GroundTarget) => {
      let cur = byUid.get(gt.uid);
      if (!cur) {
        cur = { gt, radarLocked: Boolean(lockedSet?.has(gt.uid)), underFire: false };
        byUid.set(gt.uid, cur);
      }
      return cur;
    };

    if (lockedSet) {
      for (const uid of lockedSet) {
        const gt = groundByUid.get(uid);
        if (gt) ensureEntry(gt).radarLocked = true;
      }
    }

    for (const [key, rt] of this.runtime) {
      if (rt.targetId !== targetId || rt.lostS >= 1.2) continue;
      const colonIdx = key.lastIndexOf(':');
      const uid = colonIdx >= 0 ? key.slice(0, colonIdx) : key;
      const gt = groundByUid.get(uid);
      if (!gt) continue;
      if (rt.acquireS >= Math.max(0.35, rt.lastAcquireRequiredS * 0.85) && rt.burstLeftS > 0 && rt.cooldownLeftS <= 0) {
        ensureEntry(gt).underFire = true;
      }
    }

    for (const b of this.bursts) {
      if (b.ageS > 2.2) continue;
      const gt = groundByUid.get(b.shipUid);
      if (!gt) continue;
      if (length(sub(pos, b.pos)) <= 750) {
        ensureEntry(gt).underFire = true;
      }
    }

    for (const p of this.projectiles) {
      if (p.targetOrdnanceId) continue;
      const hostileProj = team === 'blue' ? p.faction !== 'nato' : p.faction === 'nato';
      if (!hostileProj) continue;
      const gt = groundByUid.get(p.shipUid);
      if (!gt) continue;
      const toTgt = sub(pos, p.pos);
      if (length(toTgt) <= 600 && dot(toTgt, p.vel) > 0) {
        ensureEntry(gt).underFire = true;
      }
    }

    const cues: AaaThreatCue[] = [];
    for (const entry of byUid.values()) {
      cues.push({
        sourceUid: entry.gt.uid,
        sourcePos: { ...entry.gt.pos },
        sourceName: entry.gt.type.name,
        rangeM: length(sub(pos, entry.gt.pos)),
        radarLocked: entry.radarLocked,
        underFire: entry.underFire,
      });
    }
    cues.sort((a, b) => (a.underFire === b.underFire ? a.rangeM - b.rangeM : a.underFire ? -1 : 1));
    return cues;
  }

  private rand(): number {
    // Fast deterministic xorshift32
    let x = this.rngState | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x;
    return ((x >>> 0) / 0x1_0000_0000);
  }

  private randSigned(): number {
    return (this.rand() + this.rand() - 1); // triangular [-1, 1]
  }

  reset(): void {
    this.projectiles.length = 0;
    this.bursts.length = 0;
    this.runtime.clear();
    this.unitAlertS.clear();
    this.spotCooldownS.clear();
    this.activeRadarLockedMap.clear();
  }

  /** Whether `shipUid` is currently on combat alert (true when no IADS surprise tracking has been triggered yet is false). */
  isUnitAlerted(shipUid: string): boolean {
    return (this.unitAlertS.get(shipUid) ?? 0) > 0;
  }

  /** Read-only fire-control & turret slew diagnostics for a specific unit battery. */
  batteryState(shipUid: string, batteryIndex = 0): BatteryDiagnosticState | null {
    const rt = this.runtime.get(`${shipUid}:${batteryIndex}`);
    if (!rt) return null;
    const alertLeftS = this.unitAlertS.get(shipUid) ?? 0;
    return {
      targetId: rt.targetId,
      acquireS: rt.acquireS,
      acquireRequiredS: rt.lastAcquireRequiredS,
      aimDir: rt.aimDir ? { ...rt.aimDir } : null,
      slewLagDeg: rt.lastSlewLagDeg,
      omegaDegS: rt.lastOmegaDegS,
      alerted: alertLeftS > 0,
      alertLeftS,
    };
  }

  private setUnitAlert(uid: string, durationS: number): void {
    const prev = this.unitAlertS.get(uid) ?? 0;
    if (durationS > prev) this.unitAlertS.set(uid, durationS);
  }

  private alertUnitAndSiblings(uid: string, pos: Vec3, units: ReadonlyArray<{ ship: GroundTarget }>, durationS: number): void {
    this.setUnitAlert(uid, durationS);
    for (const u of units) {
      if (u.ship.uid === uid) continue;
      const d = Math.hypot(u.ship.pos.x - pos.x, u.ship.pos.y - pos.y);
      if (d <= 4_000) this.setUnitAlert(u.ship.uid, durationS);
    }
  }

  /**
   * Step all Soviet warship AAA & CIWS batteries against the player, allied NATO AI aircraft, and incoming ordnance.
   * Holds fire cleanly when `hostilitiesOpen === false` (e.g., Turn 1 peacetime overflight).
   */
  step(
    dt: number,
    ships: ReadonlyArray<GroundTarget>,
    player: NavalThreatTarget,
    ordnance: ReadonlyArray<IncomingOrdnance>,
    hostilitiesOpen: boolean,
    los?: LosTerrain | null,
    groundAt?: (x: number, y: number) => number,
    aiTargets?: ReadonlyArray<NavalThreatTarget & { id: string }>,
    opts?: NavalGunStepOptions,
  ): NavalFireOutcome {
    const outcome: NavalFireOutcome = {
      playerHits: [],
      aiHits: [],
      interceptedOrdnanceIds: [],
      spottedContacts: [],
      newShots: 0,
      newBursts: 0,
    };
    this.activeRadarLockedMap.clear();
    const windAt = opts?.windAt;
    const deltaT = opts?.deltaT ?? 0;
    const timeS = opts?.timeS ?? 0;

    for (const [sk, left] of this.spotCooldownS) {
      const rem = left - dt;
      if (rem <= 0) this.spotCooldownS.delete(sk);
      else this.spotCooldownS.set(sk, rem);
    }

    const liveBlueTargets: Array<{ target: NavalThreatTarget; isPlayer: boolean; targetId: string; prevPos: Vec3 }> = [];
    const liveRedTargets: Array<{ target: NavalThreatTarget; isPlayer: boolean; targetId: string; prevPos: Vec3 }> = [];
    if (player.alive) {
      liveBlueTargets.push({ target: player, isPlayer: true, targetId: player.id ?? 'me', prevPos: sub(player.pos, scale(player.vel, dt)) });
    }
    if (aiTargets) {
      for (const ai of aiTargets) {
        if (!ai.alive) continue;
        const entry = { target: ai, isPlayer: false, targetId: ai.id, prevPos: sub(ai.pos, scale(ai.vel, dt)) };
        if ((ai.team ?? 'blue') === 'red') liveRedTargets.push(entry);
        else liveBlueTargets.push(entry);
      }
    }

    // 1. Advance existing flak clouds
    for (let i = this.bursts.length - 1; i >= 0; i--) {
      const b = this.bursts[i]!;
      b.ageS += dt;
      if (b.ageS >= b.maxAgeS) this.bursts.splice(i, 1);
    }

    // 2. Advance ballistic projectiles with altitude-density-scaled aerodynamic drag, wind drift & gravity
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i]!;
      const prevPos: Vec3 = { ...p.pos };
      const sigma = atmosphere(p.pos.z, deltaT).sigma;
      const w = windAt ? windAt(p.pos, timeS) : ZERO_WIND;
      const rx = p.vel.x - w.x;
      const ry = p.vel.y - w.y;
      const rz = p.vel.z - w.z;
      const drag = aaaShellDragPerM(p.caliberMm) * sigma * Math.hypot(rx, ry, rz);
      const ax = -drag * rx;
      const ay = -drag * ry;
      const az = -9.81 - drag * rz;
      const stepVel: Vec3 = {
        x: p.vel.x + 0.5 * ax * dt,
        y: p.vel.y + 0.5 * ay * dt,
        z: p.vel.z + 0.5 * az * dt,
      };
      p.ageS += dt;
      p.pos.x += stepVel.x * dt;
      p.pos.y += stepVel.y * dt;
      p.pos.z += stepVel.z * dt;
      p.vel.x += ax * dt;
      p.vel.y += ay * dt;
      p.vel.z += az * dt;

      const surfaceZ = groundAt ? Math.max(0, groundAt(p.pos.x, p.pos.y)) : (los ? Math.max(0, los.heightAt(p.pos.x, p.pos.y)) : 0);
      const midX = 0.5 * (prevPos.x + p.pos.x);
      const midY = 0.5 * (prevPos.y + p.pos.y);
      const midZ = 0.5 * (prevPos.z + p.pos.z);
      const midSurfaceZ = groundAt ? Math.max(0, groundAt(midX, midY)) : (los ? Math.max(0, los.heightAt(midX, midY)) : 0);
      let remove = p.ageS >= p.maxLifeS || p.pos.z <= surfaceZ || midZ <= midSurfaceZ;

      // CIWS anti-ordnance interception check (swept direct-impact 30mm shell vs free-fall ordnance: 2.0 m physical radius;
      // anti-ship missiles with visualCiwsOnly=true are resolved authoritatively in Engagement.stepMissile).
      if (!remove && p.targetOrdnanceId) {
        const ord = ordnance.find((o) => o.id === p.targetOrdnanceId);
        if (ord && !ord.visualCiwsOnly) {
          const ordPrev = sub(ord.pos, scale(ord.vel, dt));
          const missM = closestApproach(sub(prevPos, ordPrev), sub(stepVel, ord.vel), dt).distanceM;
          if (missM <= 2.0) {
            outcome.interceptedOrdnanceIds.push(ord.id);
            this.pushBurst(p.pos, p.caliberMm, p.weapon, p.shipUid, 0.9);
            outcome.newBursts++;
            remove = true;
          }
        }
      }

      // Check opposing aircraft hit or proximity flak burst using 3D swept closest-approach & damage boxes
      const projTargets = p.faction === 'nato' ? liveRedTargets : liveBlueTargets;
      if (!remove && projTargets.length > 0) {
        if (p.flakRadiusM > 0) {
          let minDist = Infinity;
          const targetDists: number[] = new Array(projTargets.length);
          for (let ti = 0; ti < projTargets.length; ti++) {
            const lt = projTargets[ti]!;
            const d = closestApproach(sub(prevPos, lt.prevPos), sub(stepVel, lt.target.vel), dt).distanceM;
            targetDists[ti] = d;
            if (d < minDist) minDist = d;
          }
          const fuzeTrigger = minDist <= p.flakRadiusM * 1.15 || p.ageS >= p.maxLifeS - dt * 1.5;
          if (fuzeTrigger && p.ageS > 0.35) {
            this.pushBurst(p.pos, p.caliberMm, p.weapon, p.shipUid, p.caliberMm >= 100 ? 4.2 : 3.0);
            outcome.newBursts++;
            for (let ti = 0; ti < projTargets.length; ti++) {
              const dist = targetDists[ti]!;
              if (dist <= p.flakRadiusM) {
                const lt = projTargets[ti]!;
                const falloff = Math.max(0.18, 1 - dist / p.flakRadiusM);
                const detail: NavalHitDetail = {
                  targetId: lt.targetId,
                  weapon: p.weapon,
                  shipUid: p.shipUid,
                  caliberMm: p.caliberMm,
                  damagePoints: p.damagePoints * falloff,
                  kind: 'flak',
                  pos: { ...p.pos },
                  prevPos: { ...prevPos },
                  vel: { ...stepVel },
                  flakRadiusM: p.flakRadiusM,
                };
                if (lt.isPlayer) outcome.playerHits.push(detail);
                else outcome.aiHits.push(detail);
              }
            }
            remove = true;
          }
        } else {
          const shellStub = { pos: p.pos, prevPos, vel: stepVel, ageS: p.ageS, tracer: false, incendiary: false, by: p.shipUid };
          for (let ti = 0; ti < projTargets.length; ti++) {
            const lt = projTargets[ti]!;
            const t = lt.target;
            let hitPos: Vec3 | null = null;
            if (t.damageSpec && t.q) {
              const boxStrike = shellVsJet(shellStub, { pos: lt.prevPos, vel: t.vel, q: t.q }, { pos: t.pos, vel: t.vel, q: t.q }, t.damageSpec);
              if (boxStrike) hitPos = add(t.pos, qRotate(t.q, boxStrike.entryBody));
            } else {
              const dist = closestApproach(sub(prevPos, lt.prevPos), sub(stepVel, t.vel), dt).distanceM;
              if (dist <= 5.5) hitPos = { ...p.pos };
            }
            if (hitPos) {
              const detail: NavalHitDetail = {
                targetId: lt.targetId,
                weapon: p.weapon,
                shipUid: p.shipUid,
                caliberMm: p.caliberMm,
                damagePoints: p.damagePoints,
                kind: 'direct',
                pos: hitPos,
                prevPos: { ...prevPos },
                vel: { ...stepVel },
                flakRadiusM: 0,
              };
              if (lt.isPlayer) outcome.playerHits.push(detail);
              else outcome.aiHits.push(detail);
              remove = true;
              break;
            }
          }
        }
      }

      if (remove) this.projectiles.splice(i, 1);
    }

    if (!hostilitiesOpen) return outcome;

    // Collect live armed units once per tick (Soviet warships + ZSU-23-4 AND NATO M163 VADS)
    const armedUnits: Array<{ ship: GroundTarget; isShip: boolean; faction: 'soviet' | 'nato'; profile: ShipGunProfile }> = [];
    for (const ship of ships) {
      if (ship.destroyed) continue;
      const faction: 'soviet' | 'nato' = ship.type.faction === 'nato' ? 'nato' : 'soviet';
      const isShip = ship.type.kind === 'ship';
      const profile = isShip ? NAVAL_GUN_PROFILES[ship.type.id] : GROUND_AAA_PROFILES[ship.type.id];
      if (!profile || profile.batteries.length === 0) continue;
      armedUnits.push({ ship, isShip, faction, profile });
    }

    // 2.5 Update IADS radar cueing, combat shock, and Mach-1 acoustic arrival alert timers
    const surpriseMode = opts?.cuedTargets !== undefined || opts?.natoCuedTargets !== undefined;
    const cuedTargets = opts?.cuedTargets ?? [];
    const natoCuedTargets = opts?.natoCuedTargets ?? [];
    const cuedVmfIds = new Set<string>();
    const cuedArmyIds = new Set<string>();
    const cuedNatoIds = new Set<string>();
    for (const c of cuedTargets) {
      if (!c.branch || c.branch === 'vmf') cuedVmfIds.add(c.targetId);
      if (!c.branch || c.branch === 'army') cuedArmyIds.add(c.targetId);
    }
    for (const nc of natoCuedTargets) {
      cuedNatoIds.add(nc.targetId);
    }
    if (surpriseMode) {
      for (const [uid, left] of this.unitAlertS) {
        const rem = left - dt;
        if (rem <= 0) this.unitAlertS.delete(uid);
        else this.unitAlertS.set(uid, rem);
      }
      const alertSources = opts?.alertSources ?? [];
      for (const u of armedUnits) {
        const upos = u.ship.pos;
        if (u.faction === 'soviet') {
          const unitBranch = u.isShip ? 'vmf' : 'army';
          for (const c of cuedTargets) {
            if (c.branch && c.branch !== unitBranch) continue;
            if (Math.hypot(c.pos.x - upos.x, c.pos.y - upos.y) <= 45_000) {
              this.setUnitAlert(u.ship.uid, 180);
              break;
            }
          }
        } else {
          for (const nc of natoCuedTargets) {
            if (Math.hypot(nc.pos.x - upos.x, nc.pos.y - upos.y) <= 45_000) {
              this.setUnitAlert(u.ship.uid, 180);
              break;
            }
          }
        }
        for (const src of alertSources) {
          if (Math.hypot(src.x - upos.x, src.y - upos.y) <= 18_000) {
            this.setUnitAlert(u.ship.uid, 240);
            break;
          }
        }
        const unitTargets = u.faction === 'nato' ? liveRedTargets : liveBlueTargets;
        for (const lt of unitTargets) {
          const tgt = lt.target;
          const soundSpeed = atmosphere(tgt.pos.z).soundSpeed;
          const mach = length(tgt.vel) / Math.max(soundSpeed, 260);
          const rel = sub(tgt.pos, upos);
          const dist = length(rel);
          const closingMs = dist > 1 ? -dot(tgt.vel, rel) / dist : 0;
          // Too far to be heard, whatever lies between: no need to look at the ground (this ran for every gun and aircraft at 100 Hz).
          const openWarnM = acousticWarningRangeM(mach);
          if (dist > openWarnM && dist > 900) continue;
          const acousticLosClear = !los || lineOfSight(los, { x: upos.x, y: upos.y, z: upos.z + 6 }, tgt.pos, { k: K_OPTICAL }).clear;
          const warnM = openWarnM * (acousticLosClear ? 1.0 : 0.25);
          if (dist <= warnM || (acousticLosClear && dist <= 900 && closingMs <= 60)) {
            this.alertUnitAndSiblings(u.ship.uid, upos, armedUnits.filter((x) => x.faction === u.faction), 180);
            break;
          }
        }
      }
    }

    // 3. Fire live Soviet & NATO AAA / CIWS / SPAAG batteries + emit temporary spot reports
    const air = opts?.air ?? null;
    for (const { ship, isShip, faction, profile } of armedUnits) {
      const unitTargets = faction === 'nato' ? liveRedTargets : liveBlueTargets;
      const cuedSet = faction === 'nato' ? cuedNatoIds : (isShip ? cuedVmfIds : cuedArmyIds);
      const shipLen = ship.type.sizeM[0] ?? 150;
      const shipBeam = ship.type.sizeM[1] ?? 18;
      const shipDeckH = isShip ? Math.max(8, (ship.type.sizeM[2] ?? 22) * 0.48) : Math.max(2.6, ship.type.sizeM[2] ?? 2.6);
      const burningPenalty = ship.burning || ship.withdrawing;
      const fwdX = Math.sin(ship.headingRad);
      const fwdY = Math.cos(ship.headingRad);
      const rightX = fwdY;
      const rightY = -fwdX;
      const checkOrigin: Vec3 = { x: ship.pos.x, y: ship.pos.y, z: ship.pos.z + shipDeckH };

      for (let bi = 0; bi < profile.batteries.length; bi++) {
        const bat = profile.batteries[bi]!;
        // Burning/withdrawing ships lose heavy radar-directed DP flak; only sporadic close-in self-defense guns fire
        if (burningPenalty && bat.kind === 'dp-flak') continue;
        const key = `${ship.uid}:${bi}`;
        let rt = this.runtime.get(key);
        if (!rt) {
          rt = {
            burstLeftS: bat.burstDurationS * (0.75 + this.rand() * 0.25),
            cooldownLeftS: 0,
            shotTimerS: 0,
            targetId: null,
            wakeS: 0,
            acquireS: 0,
            lostS: 0,
            aimDir: null,
            lastSlewLagDeg: 0,
            lastOmegaDegS: 0,
            lastAcquireRequiredS: bat.acquireTimeS,
            track: new Map(),
            trackCheckS: TRACK_STEP_S,
          };
          this.runtime.set(key, rt);
        }

        // Track everything the director can see, in or out of gun range: the published reaction time runs from here.
        rt.trackCheckS += dt;
        if (rt.trackCheckS >= TRACK_STEP_S) {
          const stepS = Math.min(rt.trackCheckS, TRACK_STEP_S + dt);
          rt.trackCheckS = 0;
          const trackRangeM = bat.radarGuided ? Math.max(8_000, bat.maxRangeM * GUN_TRACK_RANGE_FACTOR) : OPTICAL_TRACK_RANGE_M;
          const losKind = bat.radarGuided ? K_RADAR : K_OPTICAL;
          for (const lt of unitTargets) {
            const tp = lt.target.pos;
            const dOrigin = length(sub(tp, checkOrigin));
            const tgtGround = groundAt ? Math.max(0, groundAt(tp.x, tp.y)) : (los ? Math.max(0, los.heightAt(tp.x, tp.y)) : 0);
            const tgtAgl = Math.max(0, tp.z - tgtGround);
            let seen = tgtAgl >= 10 && length(sub(tp, ship.pos)) <= trackRangeM
              && (!los || lineOfSight(los, checkOrigin, tp, { k: losKind }).clear);
            if (seen && !bat.radarGuided) {
              let clarity = 1.0;
              if (opts?.sunDir) {
                const dayFrac = daylightVisualFactor(opts.sunDir.z, false);
                if (dayFrac < 0.35 && dOrigin > 2_200 * Math.max(0.25, dayFrac * 2)) seen = false;
                else clarity *= Math.max(0.35, dayFrac);
              }
              if (seen && air) {
                const visT = transmission(air, checkOrigin, tp, 'visible').t;
                if (visT < 0.08) seen = false;
                else clarity *= clamp(Math.sqrt(visT), 0.35, 1.0);
              }
              if (seen && surpriseMode) {
                const alerted = (this.unitAlertS.get(ship.uid) ?? 0) > 0 || cuedSet.has(lt.targetId);
                if (!alerted && dOrigin > 2_600 * clamp(clarity, 0.25, 1.0)) seen = false;
              }
            }
            const rec = rt.track.get(lt.targetId);
            if (seen) {
              if (rec) {
                rec.s += stepS;
                rec.lostS = 0;
              } else rt.track.set(lt.targetId, { s: 0, lostS: 0 });
            } else if (rec) {
              rec.lostS += stepS;
              if (rec.lostS > TRACK_MEMORY_S) rt.track.delete(lt.targetId);
            }
          }
        }

        // Pick target: CIWS prioritizes incoming ordnance within 2.2 km heading toward this ship, else closest LOS aircraft
        let aimPos: Vec3 | null = null;
        let aimVel: Vec3 | null = null;
        let aimNz = 1;
        let targetOrdId: string | undefined;
        let selectedId: string | null = null;
        let selectedTargetId: string | null = null;
        let selectedIsPlayer = false;
        let selectedEcmDb = 0;

        if (bat.antiOrdnance && ordnance.length > 0 && faction === 'soviet') {
          // Real MR-123 Bass Tilt + AK-630 effective engagement window against sea-skimming ordnance: ~2.2 km down to 180 m
          let bestDist = Math.min(bat.maxRangeM, 2_200);
          for (const o of ordnance) {
            const rel = sub(o.pos, ship.pos);
            const d = length(rel);
            if (d >= bat.minRangeM && d <= bestDist && o.pos.z > 2 && o.pos.z <= bat.maxAltM) {
              const closing = -(rel.x * o.vel.x + rel.y * o.vel.y + rel.z * o.vel.z) / Math.max(d, 1);
              if (closing > 40) {
                bestDist = d;
                aimPos = o.pos;
                aimVel = o.vel;
                aimNz = 1;
                targetOrdId = o.id;
                selectedId = `ord:${o.id}`;
              }
            }
          }
        }

        if (!aimPos && unitTargets.length > 0) {
          const losKind = bat.radarGuided ? K_RADAR : K_OPTICAL;
          const maxElev = bat.kind === 'dp-flak' ? 84 : 87;
          let bestRange = Infinity;
          for (const lt of unitTargets) {
            const tgt = lt.target;
            const d = length(sub(tgt.pos, ship.pos));
            const tgtGround = groundAt ? Math.max(0, groundAt(tgt.pos.x, tgt.pos.y)) : (los ? Math.max(0, los.heightAt(tgt.pos.x, tgt.pos.y)) : 0);
            const tgtAgl = Math.max(0, tgt.pos.z - tgtGround);
            const altAboveGun = tgt.pos.z - ship.pos.z;
            const elevDeg = Math.asin(clamp((tgt.pos.z - checkOrigin.z) / Math.max(d, 1), -1, 1)) / DEG;
            if (d < bat.minRangeM || d > bat.maxRangeM || tgtAgl < 10 || altAboveGun > bat.maxAltM || elevDeg > maxElev) continue;
            if (d < bestRange && (!los || lineOfSight(los, checkOrigin, tgt.pos, { k: losKind }).clear)) {
              bestRange = d;
              aimPos = tgt.pos;
              aimVel = tgt.vel;
              aimNz = tgt.nz;
              selectedId = lt.targetId;
              selectedTargetId = lt.targetId;
              selectedIsPlayer = lt.isPlayer;
              selectedEcmDb = jammingLossDb(tgt.ecmDb, tgt.pos, tgt.vel, ship.pos);
            }
          }
        }

        // Terrain line-of-sight check for anti-ordnance
        if (aimPos && targetOrdId && los && !lineOfSight(los, checkOrigin, aimPos, { k: bat.radarGuided ? K_RADAR : K_OPTICAL }).clear) {
          aimPos = null;
        }

        // Optical mounts suffer heavy weather / cloud / rain & night obscuration (radar mounts shoot cleanly through cloud & dark)
        let visClarity = 1.0;
        if (aimPos && !bat.radarGuided) {
          if (opts?.sunDir) {
            const dayFrac = daylightVisualFactor(opts.sunDir.z, false);
            if (dayFrac < 0.35 && length(sub(aimPos, checkOrigin)) > 2_200 * Math.max(0.25, dayFrac * 2)) {
              aimPos = null;
            } else {
              visClarity *= Math.max(0.35, dayFrac);
            }
          }
          if (aimPos && air) {
            const visT = transmission(air, checkOrigin, aimPos, 'visible').t;
            if (visT < 0.08) {
              aimPos = null;
            } else {
              visClarity *= clamp(Math.sqrt(visT), 0.35, 1.0);
            }
          }
          visClarity = clamp(visClarity, 0.25, 1.0);
        }

        // Unalerted optical gunners do not spot an undetected target until inside local visual spotting range
        const unitAlerted = !surpriseMode || (this.unitAlertS.get(ship.uid) ?? 0) > 0 || (selectedTargetId !== null && cuedSet.has(selectedTargetId));
        if (aimPos && surpriseMode && !unitAlerted && !bat.radarGuided && !targetOrdId) {
          if (length(sub(aimPos, checkOrigin)) > 2_600 * visClarity) {
            aimPos = null;
          }
        }

        if (!aimPos || !aimVel || !selectedId) {
          rt.cooldownLeftS = Math.max(0, rt.cooldownLeftS - dt);
          rt.acquireS = Math.max(0, rt.acquireS - dt * 1.8);
          rt.wakeS = Math.max(0, rt.wakeS - dt);
          rt.lostS += dt;
          if (rt.lostS > 1.2) {
            rt.targetId = null;
            rt.acquireS = 0;
            rt.wakeS = 0;
          }
          continue;
        }

        if (rt.targetId !== selectedId) {
          rt.targetId = selectedId;
          rt.acquireS = 0;
          rt.lostS = 0;
        } else {
          rt.lostS = 0;
        }

        // Drag-, altitude-density-, and wind-compensated ballistic lead & instantaneous angular crossing rate
        const omegaDegS = computeCrossingRateDegS(checkOrigin, aimPos, aimVel);
        const leadWind = bat.radarGuided && windAt ? windAt(checkOrigin, timeS) : ZERO_WIND;
        const { dir: desiredDir, tof } = solveAaaBallisticLead(
          checkOrigin,
          aimPos,
          aimVel,
          bat.muzzleVelMs,
          bat.caliberMm,
          deltaT,
          leadWind,
          bat.flakRadiusM > 0 ? 22 : 8.5,
        );

        // Seed resting turret orientation on first track (keeps real traverse inertia across retargets)
        if (!rt.aimDir) {
          const initEl = 12 * DEG;
          const initAz = (!isShip || bat.mounts <= 1)
            ? ship.headingRad
            : ship.headingRad + Math.round((Math.atan2(desiredDir.x, desiredDir.y) - ship.headingRad) / (Math.PI / 2)) * (Math.PI / 2);
          rt.aimDir = {
            x: Math.sin(initAz) * Math.cos(initEl),
            y: Math.cos(initAz) * Math.cos(initEl),
            z: Math.sin(initEl),
          };
        }

        // Effective director acquisition parameters (computed ahead of wake gate for accurate diagnostics)
        const rateAcqMult = 1 + clamp((omegaDegS - 8) / bat.trackRateDegS, 0, 1.2) * (bat.radarGuided ? 0.45 : 0.95);
        const ecmFrac = bat.radarGuided ? clamp(selectedEcmDb / 14, 0, 1) : 0;
        const ecmAcqMult = 1 + 0.45 * ecmFrac;
        const visAcqMult = !bat.radarGuided ? 1 / visClarity : 1.0;
        let radarClarity = 1.0;
        let mpFrac = 0;
        if (bat.radarGuided) {
          if (air) radarClarity = clamp(transmission(air, checkOrigin, aimPos, 'radar-x').t, 0.35, 1.0);
          if (!targetOrdId) {
            const aimGround = groundAt ? Math.max(0, groundAt(aimPos.x, aimPos.y)) : (los ? Math.max(0, los.heightAt(aimPos.x, aimPos.y)) : 0);
            const aimAgl = Math.max(0, aimPos.z - aimGround);
            if (aimAgl < 40) mpFrac = clamp(1 - aimAgl / 40, 0, 1);
          }
        }
        const radarAcqMult = bat.radarGuided ? (1 / Math.sqrt(radarClarity)) * (1 + 0.30 * mpFrac) : 1.0;
        const effAcquireS = bat.acquireTimeS * (targetOrdId ? 0.5 : 1.0) * (burningPenalty ? 1.8 : 1.0) * rateAcqMult * ecmAcqMult * visAcqMult * radarAcqMult;

        // Cold-surprise wake-up gate: unalerted crews do not start slewing/locking until alerted or surpriseDelayS elapses
        if (surpriseMode && !unitAlerted && !targetOrdId) {
          rt.wakeS += dt;
          rt.lastOmegaDegS = omegaDegS;
          rt.lastSlewLagDeg = Math.acos(clamp(dot(rt.aimDir, desiredDir), -1, 1)) / DEG;
          rt.lastAcquireRequiredS = effAcquireS + bat.surpriseDelayS;
          if (rt.wakeS < bat.surpriseDelayS) {
            if (rt.cooldownLeftS > 0) rt.cooldownLeftS = Math.max(0, rt.cooldownLeftS - dt);
            continue;
          }
          this.alertUnitAndSiblings(ship.uid, ship.pos, armedUnits.filter((x) => x.faction === faction), 180);
        }

        // Continuous physical turret traverse (runs even during acquisition & barrel-cooling intervals)
        const effSlewDegS = bat.maxSlewDegS * (burningPenalty ? 0.55 : 1.0);
        rt.aimDir = slewDirection(rt.aimDir, desiredDir, effSlewDegS * DEG * dt);
        const slewLagDeg = Math.acos(clamp(dot(rt.aimDir, desiredDir), -1, 1)) / DEG;
        rt.lastSlewLagDeg = slewLagDeg;
        rt.lastOmegaDegS = omegaDegS;
        rt.lastAcquireRequiredS = effAcquireS;
        rt.acquireS = Math.min(effAcquireS + 1, rt.acquireS + dt);
        if (bat.radarGuided && !targetOrdId && selectedTargetId && rt.acquireS > 0.25 && rt.lostS < 0.8) {
          let uidSet = this.activeRadarLockedMap.get(selectedTargetId);
          if (!uidSet) {
            uidSet = new Set<string>();
            this.activeRadarLockedMap.set(selectedTargetId, uidSet);
          }
          uidSet.add(ship.uid);
        }

        if (!targetOrdId && selectedTargetId && rt.acquireS >= 0.35 * effAcquireS) {
          const spotKey = `${ship.uid}:${selectedTargetId}`;
          if ((this.spotCooldownS.get(spotKey) ?? 0) <= 0) {
            this.spotCooldownS.set(spotKey, 2.0);
            outcome.spottedContacts.push({
              sourceUid: ship.uid,
              sourceName: ship.type.name,
              sourceTypeId: ship.type.id,
              faction,
              sourcePos: { ...ship.pos },
              targetId: selectedTargetId,
              targetPos: { ...aimPos },
              targetVel: { ...aimVel },
              isPlayer: selectedIsPlayer,
              radarGuided: bat.radarGuided,
            });
          }
        }

        const maxFireErrDeg = bat.radarGuided ? 14 : 18;
        const reacting = !targetOrdId && selectedTargetId !== null
          && (rt.track.get(selectedTargetId)?.s ?? 0) < bat.reactionTimeS * ecmAcqMult * visAcqMult;
        if (reacting || rt.acquireS < effAcquireS || slewLagDeg > maxFireErrDeg) {
          if (rt.cooldownLeftS > 0) rt.cooldownLeftS = Math.max(0, rt.cooldownLeftS - dt);
          continue;
        }

        if (rt.cooldownLeftS > 0) {
          rt.cooldownLeftS -= dt;
          continue;
        }

        rt.burstLeftS -= dt;
        rt.shotTimerS -= dt;
        if (rt.burstLeftS <= 0) {
          rt.cooldownLeftS = bat.cooldownS * (burningPenalty ? 2.4 : 1.0) * (0.75 + this.rand() * 0.5);
          rt.burstLeftS = bat.burstDurationS * (0.7 + this.rand() * 0.6);
          continue;
        }

        if (rt.shotTimerS > 0) continue;

        // Effective active mounts on the engaged beam (roughly half of port/starboard flank mounts can bear at once)
        const activeMounts = Math.max(1, Math.min(3, Math.ceil(bat.mounts * 0.5)));
        rt.shotTimerS = (bat.salvoIntervalS / Math.sqrt(activeMounts)) * (burningPenalty ? 1.8 : 1.0);

        if (this.projectiles.length >= MAX_PROJECTILES) continue;

        // Place muzzle on a realistic superstructure/deck station (or turret roof for ZSU-23-4)
        const mountIdx = Math.floor(this.rand() * bat.mounts);
        const along = !isShip ? 0 : bat.kind === 'ciws'
          ? (mountIdx % 2 === 0 ? 0.12 : -0.18) * shipLen
          : (mountIdx % 2 === 0 ? 0.3 : -0.28) * shipLen;
        // The mounts on the side facing the target fire, never those that would shoot across their own deck.
        const side = !isShip || bat.kind !== 'ciws' ? 0 : (rt.aimDir.x * rightX + rt.aimDir.y * rightY >= 0 ? 1 : -1) * shipBeam * 0.42;
        const origin: Vec3 = {
          x: ship.pos.x + fwdX * along + rightX * side,
          y: ship.pos.y + fwdY * along + rightY * side,
          z: ship.pos.z + shipDeckH,
        };

        // Fire along actual physical barrel direction (preserving slew lag) with crossing/jink/ECM/weather error
        const rateRatio = omegaDegS / Math.max(bat.trackRateDegS, 1);
        const crossingSpreadMult = clamp(1 + (bat.radarGuided ? 0.55 : 1.15) * rateRatio * rateRatio, 1, 4.5);
        const tofFactor = clamp(tof / 1.5, 0.5, 2.2);
        const maneuverPenalty = 1 + Math.max(0, Math.abs(aimNz - 1) - 0.5) * 0.55 * tofFactor;
        const ecmSpreadMult = 1 + 0.50 * ecmFrac;
        const visSpreadMult = !bat.radarGuided ? 1 + (1 - visClarity) * 0.85 : 1.0;
        const radarSpreadMult = bat.radarGuided ? (1 + (1 - radarClarity) * 0.75 + 0.45 * mpFrac) : 1.0;
        const spread = bat.spreadRad * crossingSpreadMult * maneuverPenalty * ecmSpreadMult * visSpreadMult * radarSpreadMult;

        const kMax = aaaShellDragPerM(bat.caliberMm) * atmosphere(0.5 * Math.min(bat.maxAltM, 4_000), deltaT).sigma;
        const maxDragTof = kMax > 1e-6
          ? (Math.exp(Math.min(kMax * bat.maxRangeM * 1.15, 3.5)) - 1) / (kMax * bat.muzzleVelMs)
          : (bat.maxRangeM * 1.15) / bat.muzzleVelMs;
        const maxLife = bat.flakRadiusM > 0
          ? Math.min(tof * (0.94 + this.rand() * 0.14), Math.min(24, Math.max(tof * 1.08, maxDragTof)))
          : Math.min(7.0, maxDragTof);

        // Hold fire while another ship could be hit; the mount keeps following the target.
        if (isShip && shipInLineOfFire(origin, rt.aimDir, bat.muzzleVelMs, Math.max(0.4, maxLife), spread, bat.flakRadiusM, ship.uid, ships, bat.caliberMm)) continue;

        const ux = rt.aimDir.x + this.randSigned() * spread;
        const uy = rt.aimDir.y + this.randSigned() * spread;
        const uz = rt.aimDir.z + this.randSigned() * spread;
        const norm = Math.max(1e-4, Math.hypot(ux, uy, uz));

        this.projectiles.push({
          id: this.nextId++,
          shipUid: ship.uid,
          faction,
          weapon: bat.weapon,
          kind: bat.kind,
          caliberMm: bat.caliberMm,
          pos: origin,
          vel: {
            x: (ux / norm) * bat.muzzleVelMs,
            y: (uy / norm) * bat.muzzleVelMs,
            z: (uz / norm) * bat.muzzleVelMs,
          },
          ageS: 0,
          maxLifeS: Math.max(0.4, maxLife),
          flakRadiusM: bat.flakRadiusM,
          damagePoints: bat.damagePoints,
          targetOrdnanceId: targetOrdId,
        });
        outcome.newShots++;
      }
    }

    return outcome;
  }

  private pushBurst(pos: Vec3, caliberMm: number, weapon: string, shipUid: string, maxAgeS: number): void {
    if (this.bursts.length >= MAX_BURSTS) this.bursts.shift();
    this.bursts.push({
      id: this.nextId++,
      pos: { ...pos },
      caliberMm,
      weapon,
      shipUid,
      ageS: 0,
      maxAgeS,
    });
  }
}
