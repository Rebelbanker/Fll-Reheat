import { DEG, G0, add, clamp, cross, dot, length, normalize, qRotateInv, scale, sub, type Quat, type Vec3 } from '../vec';
import { K_OPTICAL, K_RADAR, lineOfSight, type LosTerrain } from '../sensors/lineOfSight';
import { chaffCorridorAttenuation, daylightVisualFactor, observeFlare, observeHeat, observeRadar, type SensedObject, type SensorEnvironment } from '../sensors/observe';
import { jammingLossDb } from '../sensors/jamming';
import { transmission } from '../sensors/transmission';
import { effectiveIrDecoyRejection, type SeekerSpec } from '../sensors/seeker';
import type { DamageSpec, WarheadSpec } from './damage';
import { segmentIntersectsBox } from './combatGuidance';
import { closestApproach, newMissileFlight, pnCommand, stepMissileFlight, type MissileFlightSpec, type MissileFlightState } from './missileFlight';
import { isMobileSamType, scheduleMobileSamScoot, type GroundTarget } from './groundTargets';
import { NAVAL_RADAR_SPECS } from './navalRadar';
import { sovietBranchForGroundType, type SovietBranch } from './sovietIads';
import type { Rng } from '../battle/rng';
import type { Decoy } from '../countermeasures';

// Live Soviet & NATO SAM battery simulation (pure sim, deterministic).
// Uses observeRadar() with Earth curvature, terrain masking, low-altitude surface clutter, rain,
// multipath jitter, Sky Shadow ECM, chaff seduction, Doppler notching, optical EO backup (SHORAD),
// vertical cold-launch VLS profiles, midcourse lofting, truth-differentiated PN, shoot-shoot salvo
// doctrine, and historical 1986 mechanical/guidance/fuze defect probabilities.

export type SamGuidanceMode = 'tvm' | 'sarh' | 'command' | 'command-eo' | 'ir';
export type SamDefectKind = 'none' | 'ignition' | 'guidance' | 'fuze-dud' | 'fuze-early';

/** A vertical-launch missile starts tipping over this long after its motor lights, at this rate. Estimated. */
const VLS_TIP_START_S = 0.3;
const VLS_TIP_RATE_DEG_S = 55;

export interface SamLoftSpec {
  /** Minimum slant range (m) to trigger midcourse energy lofting. */
  minRangeM: number;
  /** Peak upward loft pitch angle (degrees) during midcourse climb. */
  apexAngleDeg: number;
  /** Slant range (m) at which loft tapers off into terminal PN dive. */
  diveRangeM: number;
}

export interface SamReliabilitySpec {
  ignitionFailProb: number;
  guidanceFailProb: number;
  fuzeFailProb: number;
}

export interface SamOpticalBackupSpec {
  /** Typical steady pointing error of an operator following the target by hand, milliradians seen from the launcher. */
  errorMrad: number;
  /** How far behind a turning target the operator's aim trails, seconds. */
  lagS: number;
}

export interface SamSystemSpec {
  id: string;
  name: string;
  symbol: string;
  guidanceMode: SamGuidanceMode;
  /** ECM/chaff rejection capability (0.35 early 1960s .. 0.85 modern phased-array). */
  eccmLevel: number;
  /** True for cold-launch vertical canister VLS (SA-10 / SA-N-6). */
  verticalLaunch?: boolean;
  /** Midcourse lofting profile for medium/long-range missiles. */
  loft?: SamLoftSpec;
  /** Simultaneous distinct targets engaged per battery/ship. */
  channels: number;
  /** Missiles per salvo (2 for shoot-shoot doctrine, reduced to 1 on Cadet). */
  salvoSize: 1 | 2;
  /** Seconds between 1st and 2nd missile in a salvo. */
  salvoSpacingS: number;
  /** Maximum engagement ceiling altitude MSL (m). */
  maxAltM: number;
  /** Physical missile dimensions (m) for 3D rendering. */
  lengthM: number;
  diameterM: number;
  reliability: SamReliabilitySpec;
  /** Radar unit typeId that must survive for this launcher to fire (null for self-contained TELARs & ships). */
  requiresRadarType: string | null;
  minRangeM: number;
  maxRangeM: number;
  /** Lock settle time before launch at Normal difficulty (seconds). */
  /** Time to settle a fresh launch solution on a target already engaged (follow-up shots). */
  lockTimeS: number;
  /** Detection to first launch, from published figures. The same at every difficulty. */
  reactionTimeS: number;
  /** Detection to first launch when a command post or radar network has already given it the target. */
  reactionCuedTimeS?: number;
  reloadS: number;
  ammo: number;
  /**
   * What the crew can still do through the daylight optical sight once jamming or chaff has spoilt the radar picture. Without this a
   * 'command-eo' system tracks perfectly by eye.
   */
  opticalBackup?: SamOpticalBackupSpec;
  /** Share of heat-seeking rounds no flare will fool, in daylight (as `flareProofChance` on the air-launched heat missiles). */
  flareProofChance?: number;
  /**
   * Share of radar-guided rounds that follow the target's reflection in the sea when it flies at 60 m or lower, fading to none at 180 m.
   * Estimated: Sea Dart hit with 2 of 19 rounds against low aircraft in 1982, against 4 of 5 higher up.
   */
  seaImageChance?: number;
  /** Half-angle engagement sector of this system's fire-control radar / phased array face (deg). */
  sectorHalfDeg?: number;
  /** Mechanical rotation / re-orientation speed of fire-control dish between sectors (deg/s). */
  dishSlewDegS?: number;
  /** Additional crew/radar reaction time when caught cold without same-branch IADS cueing (s). */
  coldSurpriseS?: number;
  /** Optional receding-target WEZ clamp floor (default 0.58; lower for short-burn SHORAD vs Mach 1 egress). */
  recedingRangeFloor?: number;
  /** Maximum target elevation angle above the horizon (deg, overhead cone-of-silence limit). */
  maxElevDeg?: number;
  radar: SeekerSpec;
  flight: MissileFlightSpec;
  proximityM: number;
  warheadDamage: number;
  /** What actually goes off (see `samWarhead`). */
  warhead?: WarheadSpec;
  /** No proximity fuze: when it goes off it has hit the airframe (Rapier). */
  contactFuzed?: boolean;
}

/**
 * A blast-fragmentation warhead from its published total mass. The share that is explosive (about 45 % as TNT), the share that becomes
 * fragments (about 45 %) and the fragment size are estimates. Warhead masses: published figures for each missile (approximate).
 */
export function samWarhead(totalMassKg: number, type: 'blast-frag' | 'expanding-rod' = 'blast-frag'): WarheadSpec {
  const massG = totalMassKg > 100 ? 10 : totalMassKg >= 40 ? 8 : totalMassKg >= 10 ? 5 : 3;
  return {
    type,
    totalMassKg,
    explosiveKgTnt: totalMassKg * 0.45,
    fragments: { count: Math.round((totalMassKg * 0.45 * 1000) / massG), massG, speedMs: 1900 },
    sprayHalfAngleDeg: 30,
  };
}

const REL_NATO_MODERN: SamReliabilitySpec = { ignitionFailProb: 0.015, guidanceFailProb: 0.02, fuzeFailProb: 0.02 };
const REL_NATO_SHORAD: SamReliabilitySpec = { ignitionFailProb: 0.02, guidanceFailProb: 0.03, fuzeFailProb: 0.025 };
const REL_SOV_MODERN: SamReliabilitySpec = { ignitionFailProb: 0.035, guidanceFailProb: 0.055, fuzeFailProb: 0.045 };
const REL_SOV_MID: SamReliabilitySpec = { ignitionFailProb: 0.04, guidanceFailProb: 0.07, fuzeFailProb: 0.05 };
const REL_SOV_EARLY: SamReliabilitySpec = { ignitionFailProb: 0.065, guidanceFailProb: 0.12, fuzeFailProb: 0.075 };

/**
 * 5V55R round, ashore and afloat. Solid motor at about 235 s specific impulse and drag set so that, climbing steeply into thin air first, it
 * reaches a jet at medium height about 58 km out in 65 s (published: reach 75 km, top speed 1,900 to 2,000 m/s). Estimated.
 */
const S300_FLIGHT = { launchMassKg: 1480, propellantKg: 860, boostThrustN: 220_000, boostTimeS: 9.0, sustainThrustN: 0, sustainTimeS: 0, refAreaM2: 0.20, cdMach: [[0, 0.26], [1, 0.43], [4, 0.26]] as Array<[number, number]>, cnAlphaPerRad: 22, cnMax: 12, maxG: 18, navGain: 3.5, maxFlightS: 90, minSpeedMs: 260, tauS: 0.36, apn: false };

/**
 * V-611M round of the Shtorm-M. Published: 1,844 kg, 0.6 m across, top speed 1,200 m/s, 650 to 800 m/s on average, reach 55 km. Propellant,
 * thrust and drag set to give those speeds. Estimated.
 */
const SHTORM_FLIGHT = { launchMassKg: 1844, propellantKg: 1000, boostThrustN: 240_000, boostTimeS: 4.0, sustainThrustN: 67_000, sustainTimeS: 18, refAreaM2: 0.283, cdMach: [[0, 0.3], [1, 0.5], [3, 0.3]] as Array<[number, number]>, cnAlphaPerRad: 18, cnMax: 10, maxG: 14, navGain: 3.2, maxFlightS: 80, minSpeedMs: 210, tauS: 0.42, apn: false };

/*
 * Reaction times (detection to launch). Published: SA-6 22-28 s (24 used), SA-8 about 26 s, SA-11 22 s, SA-13 6.5 s, SA-N-7 16-19 s (18),
 * S-300 5-7 s with a command post and 22 s alone (the later PMU1 version), Rapier about 6 s, I-Hawk about 30 s before its 1980s upgrades (20).
 * No figure found, so estimated: SA-N-1 30 s, SA-N-3 28 s, SA-N-4 as the SA-8.
 */
/** Osa crew on the optical sight with the radar jammed or full of chaff. Estimated, set so the SA-8's results fit 1973-1999 combat records. */
const OSA_OPTICAL: SamOpticalBackupSpec = { errorMrad: 1.8, lagS: 0.55 };

/** Jamming this strong (dB) spoils the radar picture enough that an SA-8 crew has to follow the target through the optical sight. Estimated. */
const JAM_SPOILS_DB = 3;
/** Jamming this strong (dB) helps chaff as much as jamming can. Estimated. */
const JAM_FULL_CHAFF_DB = 9;


/**
 * How well chaff works for a jet that holds its course towards or away from the radar. Low down the radar already has the surface behind the
 * jet to deal with; high in clear air the chaff just drops behind and the tracker stays on the jet, unless the jet also turns. Estimated.
 */
const steadyChaff = (altM: number): number => 0.75 - 0.6 * clamp((altM - 1_000) / 2_000, 0, 1);

/** A SAM's radar starts working a closing target this many times farther out than it can shoot. Estimated. */
export const SAM_TRACK_RANGE_FACTOR = 2;

/*
 * `jamFactor`: how badly a jammer hurts each radar. The 1960s sets (SA-N-1, SA-N-3, SA-6) suffer most; the single-pulse trackers of the
 * SA-11 and SA-10 families were designed to resist it. Estimated: no real figures are public.
 */
export const SAM_CATALOG: Record<string, SamSystemSpec> = {
  'sa-10-tel': {
    id: 'sa-10', name: 'SA-10 Grumble (5V55R)', symbol: '10', guidanceMode: 'tvm', eccmLevel: 0.72,
    verticalLaunch: true, loft: { minRangeM: 26_000, apexAngleDeg: 50, diveRangeM: 20_000 },
    channels: 4, salvoSize: 2, salvoSpacingS: 2.5, maxAltM: 25_000, lengthM: 7.25, diameterM: 0.51, reliability: REL_SOV_MODERN,
    requiresRadarType: 'sa-10-radar', minRangeM: 3000, maxRangeM: 68_000, reactionTimeS: 22, reactionCuedTimeS: 7, lockTimeS: 4.5, reloadS: 14, ammo: 4,
    sectorHalfDeg: 60, dishSlewDegS: 30, coldSurpriseS: 3.5, maxElevDeg: 80,
    radar: {
      kind: 'radar', band: 'radar-x', fovDeg: 360, gimbalDeg: 90, trackRateDegS: 40, memoryS: 2.5, settleS: 0.4,
      acquireSnr: 1.0, loseSnr: 0.45, noiseDeg: 0.35, refRangeM: 65_000,
      radar: { notchMs: 28, clutterElevDeg: 2.0, maxRangeM: 80_000, dopplerGateMs: 18, clutterLossDb: 7, multipathAltM: 60, multipathNoiseDeg: 2.1, minAltM: 25, jamFactor: 0.55 },
    },
    flight: S300_FLIGHT,
    proximityM: 24, warheadDamage: 95, warhead: samWarhead(133),
  },
  'sa-11-telar': {
    id: 'sa-11', name: 'SA-11 Gadfly (9M38)', symbol: '11', guidanceMode: 'sarh', eccmLevel: 0.56,
    loft: { minRangeM: 10_000, apexAngleDeg: 24, diveRangeM: 7_500 },
    channels: 1, salvoSize: 2, salvoSpacingS: 2.4, maxAltM: 14_000, lengthM: 5.55, diameterM: 0.40, reliability: REL_SOV_MID,
    requiresRadarType: null, minRangeM: 2500, maxRangeM: 32_000, reactionTimeS: 22, lockTimeS: 5.0, reloadS: 16, ammo: 4,
    sectorHalfDeg: 28, dishSlewDegS: 32, coldSurpriseS: 5.0, maxElevDeg: 78,
    radar: {
      kind: 'radar', band: 'radar-x', fovDeg: 360, gimbalDeg: 90, trackRateDegS: 35, memoryS: 2.0, settleS: 0.5,
      acquireSnr: 1.0, loseSnr: 0.5, noiseDeg: 0.42, refRangeM: 38_000,
      radar: { notchMs: 25, clutterElevDeg: 2.5, maxRangeM: 42_000, dopplerGateMs: 16, clutterLossDb: 9, multipathAltM: 75, multipathNoiseDeg: 2.3, minAltM: 30, jamFactor: 0.78 },
    },
    flight: { launchMassKg: 690, propellantKg: 330, boostThrustN: 86_000, boostTimeS: 5.5, sustainThrustN: 26_000, sustainTimeS: 8.5, refAreaM2: 0.125, cdMach: [[0, 0.34], [1, 0.62], [3, 0.42]], cnAlphaPerRad: 20, cnMax: 11, maxG: 16, navGain: 3.4, maxFlightS: 45, minSpeedMs: 220, tauS: 0.38, apn: false },
    proximityM: 18, warheadDamage: 80, warhead: samWarhead(70),
  },
  'sa-6-tel': {
    id: 'sa-6', name: 'SA-6 Gainful (3M9)', symbol: '6', guidanceMode: 'sarh', eccmLevel: 0.38,
    loft: { minRangeM: 9_000, apexAngleDeg: 20, diveRangeM: 6_500 },
    channels: 1, salvoSize: 2, salvoSpacingS: 2.8, maxAltM: 12_000, lengthM: 5.8, diameterM: 0.335, reliability: REL_SOV_EARLY,
    requiresRadarType: 'sa-6-radar', minRangeM: 3500, maxRangeM: 24_000, reactionTimeS: 24, lockTimeS: 6.0, reloadS: 18, ammo: 4,
    sectorHalfDeg: 24, dishSlewDegS: 24, coldSurpriseS: 7.0, maxElevDeg: 72,
    radar: {
      kind: 'radar', band: 'radar-x', fovDeg: 360, gimbalDeg: 90, trackRateDegS: 30, memoryS: 1.8, settleS: 0.6,
      acquireSnr: 1.0, loseSnr: 0.5, noiseDeg: 0.52, refRangeM: 30_000,
      radar: { notchMs: 30, clutterElevDeg: 3.0, maxRangeM: 34_000, dopplerGateMs: 20, clutterLossDb: 11, multipathAltM: 95, multipathNoiseDeg: 2.7, minAltM: 45, jamFactor: 1.25 },
    },
    flight: { launchMassKg: 599, propellantKg: 249, boostThrustN: 64_000, boostTimeS: 4.5, sustainThrustN: 18_000, sustainTimeS: 14, refAreaM2: 0.088, cdMach: [[0, 0.40], [1, 0.76], [2.8, 0.52]], cnAlphaPerRad: 18, cnMax: 10, maxG: 14, navGain: 3.2, maxFlightS: 40, minSpeedMs: 210, tauS: 0.40, apn: false },
    proximityM: 16, warheadDamage: 72, warhead: samWarhead(59),
  },
  'sa-8-telar': {
    id: 'sa-8', name: 'SA-8 Gecko (9M33)', symbol: '8', guidanceMode: 'command-eo', eccmLevel: 0.46,
    channels: 1, salvoSize: 2, salvoSpacingS: 2.2, maxAltM: 5_500, lengthM: 3.16, diameterM: 0.21, reliability: REL_SOV_MID,
    requiresRadarType: null, minRangeM: 1500, maxRangeM: 12_000, opticalBackup: OSA_OPTICAL, reactionTimeS: 26, lockTimeS: 4.5, reloadS: 12, ammo: 6,
    sectorHalfDeg: 25, dishSlewDegS: 35, coldSurpriseS: 6.0, recedingRangeFloor: 0.38, maxElevDeg: 75,
    radar: {
      kind: 'radar', band: 'radar-x', fovDeg: 360, gimbalDeg: 90, trackRateDegS: 40, memoryS: 1.5, settleS: 0.5,
      acquireSnr: 1.0, loseSnr: 0.5, noiseDeg: 0.46, refRangeM: 18_000,
      radar: { notchMs: 22, clutterElevDeg: 2.5, maxRangeM: 20_000, clutterLossDb: 8, multipathAltM: 55, multipathNoiseDeg: 2.2, minAltM: 25, jamFactor: 1.15 },
    },
    flight: { launchMassKg: 130, propellantKg: 48, boostThrustN: 22_000, boostTimeS: 2.5, sustainThrustN: 4200, sustainTimeS: 9.0, refAreaM2: 0.034, cdMach: [[0, 0.45], [1, 0.88], [2.4, 0.65]], cnAlphaPerRad: 20, cnMax: 10, maxG: 15, navGain: 3.3, maxFlightS: 24, minSpeedMs: 170, tauS: 0.35, apn: false },
    proximityM: 12, warheadDamage: 55, warhead: samWarhead(19),
  },
  'sa-13-telar': {
    id: 'sa-13', name: 'SA-13 Gopher (9M37M)', symbol: '13', guidanceMode: 'ir', eccmLevel: 0.50,
    channels: 1, salvoSize: 2, salvoSpacingS: 1.8, maxAltM: 3_500, lengthM: 2.23, diameterM: 0.12, reliability: REL_SOV_MID,
    requiresRadarType: null, minRangeM: 500, maxRangeM: 5_000, flareProofChance: 0.14, reactionTimeS: 6.5, lockTimeS: 3.0, reloadS: 10, ammo: 4,
    sectorHalfDeg: 35, dishSlewDegS: 45, coldSurpriseS: 3.5, recedingRangeFloor: 0.45, maxElevDeg: 80,
    radar: {
      kind: 'ir', band: 'ir', fovDeg: 4.5, gimbalDeg: 75, trackRateDegS: 35, memoryS: 1.5, settleS: 0.3,
      acquireSnr: 1.0, loseSnr: 0.45, noiseDeg: 0.20, refRangeM: 3_800,
      ir: { sees: { tailpipe: 1.0, plume: 0.65, skin: 0.35 }, sunSnr: 24, sunConeDeg: 6, decoyRejection: 1.25 },
    },
    flight: { launchMassKg: 40, propellantKg: 16, boostThrustN: 8_200, boostTimeS: 1.8, sustainThrustN: 2_200, sustainTimeS: 4.5, refAreaM2: 0.0113, cdMach: [[0, 0.45], [1, 0.88], [2.2, 0.65]], cnAlphaPerRad: 20, cnMax: 13, maxG: 18, navGain: 3.8, maxFlightS: 15, minSpeedMs: 160, tauS: 0.16, apn: false },
    proximityM: 5.5, warheadDamage: 32, warhead: samWarhead(3, 'expanding-rod'),
  },
  'ship-kirov': {
    id: 'sa-n-6', name: 'Kirov S-300F Fort (SA-N-6)', symbol: 'KR', guidanceMode: 'tvm', eccmLevel: 0.72, seaImageChance: 0.55,
    verticalLaunch: true, loft: { minRangeM: 26_000, apexAngleDeg: 50, diveRangeM: 20_000 },
    channels: 4, salvoSize: 2, salvoSpacingS: 2.5, maxAltM: 25_000, lengthM: 7.25, diameterM: 0.51, reliability: REL_SOV_MODERN,
    requiresRadarType: null, minRangeM: 3500, maxRangeM: 72_000, reactionTimeS: 22, reactionCuedTimeS: 7, lockTimeS: 4.5, reloadS: 10, ammo: 12,
    sectorHalfDeg: 60, dishSlewDegS: 30, coldSurpriseS: 3.5, maxElevDeg: 80,
    radar: {
      kind: 'radar', band: 'radar-x', fovDeg: 360, gimbalDeg: 90, trackRateDegS: 40, memoryS: 2.5, settleS: 0.4,
      acquireSnr: 1.0, loseSnr: 0.45, noiseDeg: 0.35, refRangeM: 74_000,
      radar: { notchMs: 28, clutterElevDeg: 2.0, maxRangeM: 88_000, dopplerGateMs: 18, clutterLossDb: 8, multipathAltM: 60, multipathNoiseDeg: 2.1, minAltM: 25, jamFactor: 0.55 },
    },
    flight: S300_FLIGHT,
    proximityM: 24, warheadDamage: 95, warhead: samWarhead(133),
  },
  'ship-slava': {
    id: 'sa-n-6', name: 'Slava S-300F Fort (SA-N-6)', symbol: 'SL', guidanceMode: 'tvm', eccmLevel: 0.72, seaImageChance: 0.55,
    verticalLaunch: true, loft: { minRangeM: 26_000, apexAngleDeg: 50, diveRangeM: 20_000 },
    channels: 4, salvoSize: 2, salvoSpacingS: 2.5, maxAltM: 25_000, lengthM: 7.25, diameterM: 0.51, reliability: REL_SOV_MODERN,
    requiresRadarType: null, minRangeM: 3500, maxRangeM: 68_000, reactionTimeS: 22, reactionCuedTimeS: 7, lockTimeS: 4.8, reloadS: 11, ammo: 10,
    sectorHalfDeg: 60, dishSlewDegS: 28, coldSurpriseS: 4.0, maxElevDeg: 80,
    radar: {
      kind: 'radar', band: 'radar-x', fovDeg: 360, gimbalDeg: 90, trackRateDegS: 40, memoryS: 2.5, settleS: 0.4,
      acquireSnr: 1.0, loseSnr: 0.45, noiseDeg: 0.35, refRangeM: 70_000,
      radar: { notchMs: 28, clutterElevDeg: 2.0, maxRangeM: 84_000, dopplerGateMs: 18, clutterLossDb: 8, multipathAltM: 60, multipathNoiseDeg: 2.1, minAltM: 25, jamFactor: 0.55 },
    },
    flight: S300_FLIGHT,
    proximityM: 24, warheadDamage: 95, warhead: samWarhead(133),
  },
  'ship-sovremenny': {
    id: 'sa-n-7', name: 'Sovremenny M-22 Uragan (SA-N-7)', symbol: 'SV', guidanceMode: 'sarh', eccmLevel: 0.56, seaImageChance: 0.55,
    loft: { minRangeM: 10_000, apexAngleDeg: 24, diveRangeM: 7_500 },
    channels: 2, salvoSize: 2, salvoSpacingS: 2.4, maxAltM: 14_000, lengthM: 5.55, diameterM: 0.40, reliability: REL_SOV_MID,
    requiresRadarType: null, minRangeM: 2500, maxRangeM: 28_000, reactionTimeS: 18, lockTimeS: 4.5, reloadS: 12, ammo: 8,
    sectorHalfDeg: 30, dishSlewDegS: 32, coldSurpriseS: 4.5, maxElevDeg: 78,
    radar: {
      kind: 'radar', band: 'radar-x', fovDeg: 360, gimbalDeg: 90, trackRateDegS: 38, memoryS: 2.0, settleS: 0.5,
      acquireSnr: 1.0, loseSnr: 0.5, noiseDeg: 0.42, refRangeM: 35_000,
      radar: { notchMs: 25, clutterElevDeg: 2.2, maxRangeM: 38_000, dopplerGateMs: 16, clutterLossDb: 9, multipathAltM: 65, multipathNoiseDeg: 2.3, minAltM: 18, jamFactor: 0.78 },
    },
    flight: { launchMassKg: 690, propellantKg: 330, boostThrustN: 86_000, boostTimeS: 5.5, sustainThrustN: 26_000, sustainTimeS: 8.5, refAreaM2: 0.125, cdMach: [[0, 0.34], [1, 0.62], [3, 0.42]], cnAlphaPerRad: 20, cnMax: 11, maxG: 16, navGain: 3.4, maxFlightS: 45, minSpeedMs: 220, tauS: 0.38, apn: false },
    proximityM: 18, warheadDamage: 78, warhead: samWarhead(70),
  },
  'ship-kiev': {
    // Authentic 1986 M-11 Shtorm (SA-N-3 Goblet): 100 m minimum altitude floor — TSR-2 TFR sea-skimming under-flies it!
    id: 'sa-n-3', name: 'Kiev M-11 Shtorm (SA-N-3)', symbol: 'KV', guidanceMode: 'command', eccmLevel: 0.36,
    loft: { minRangeM: 18_000, apexAngleDeg: 38, diveRangeM: 14_000 },
    channels: 2, salvoSize: 2, salvoSpacingS: 2.6, maxAltM: 25_000, lengthM: 6.1, diameterM: 0.60, reliability: REL_SOV_EARLY,
    requiresRadarType: null, minRangeM: 3000, maxRangeM: 55_000, reactionTimeS: 28, lockTimeS: 5.5, reloadS: 16, ammo: 8,
    sectorHalfDeg: 25, dishSlewDegS: 22, coldSurpriseS: 5.5, maxElevDeg: 72,
    radar: {
      kind: 'radar', band: 'radar-x', fovDeg: 360, gimbalDeg: 90, trackRateDegS: 30, memoryS: 2.0, settleS: 0.5,
      acquireSnr: 1.0, loseSnr: 0.5, noiseDeg: 0.50, refRangeM: 60_000,
      radar: { notchMs: 26, clutterElevDeg: 3.0, maxRangeM: 70_000, clutterLossDb: 18, multipathAltM: 120, multipathNoiseDeg: 2.3, minAltM: 100, jamFactor: 1.30 },
    },
    flight: SHTORM_FLIGHT,
    proximityM: 24, warheadDamage: 75, warhead: samWarhead(150),
  },
  'ship-kresta2': {
    // Authentic 1986 Kresta II M-11 Shtorm (SA-N-3 Goblet): 100 m minimum altitude floor, 2 channels
    id: 'sa-n-3', name: 'Kresta II M-11 Shtorm (SA-N-3)', symbol: 'K2', guidanceMode: 'command', eccmLevel: 0.36,
    loft: { minRangeM: 18_000, apexAngleDeg: 38, diveRangeM: 14_000 },
    channels: 2, salvoSize: 2, salvoSpacingS: 2.6, maxAltM: 25_000, lengthM: 6.1, diameterM: 0.60, reliability: REL_SOV_EARLY,
    requiresRadarType: null, minRangeM: 3000, maxRangeM: 55_000, reactionTimeS: 28, lockTimeS: 5.8, reloadS: 17, ammo: 6,
    sectorHalfDeg: 25, dishSlewDegS: 22, coldSurpriseS: 5.5, maxElevDeg: 72,
    radar: {
      kind: 'radar', band: 'radar-x', fovDeg: 360, gimbalDeg: 90, trackRateDegS: 30, memoryS: 2.0, settleS: 0.5,
      acquireSnr: 1.0, loseSnr: 0.5, noiseDeg: 0.50, refRangeM: 58_000,
      radar: { notchMs: 26, clutterElevDeg: 3.0, maxRangeM: 68_000, clutterLossDb: 18, multipathAltM: 120, multipathNoiseDeg: 2.3, minAltM: 100, jamFactor: 1.30 },
    },
    flight: SHTORM_FLIGHT,
    proximityM: 24, warheadDamage: 75, warhead: samWarhead(150),
  },
  'ship-kashin': {
    // Forward radar picket Kashin: M-1 Volna (SA-N-1 Goa), 100 m floor, single-channel Peel Group. V-601 round, published: 980 kg, 730 m/s,
    // 14 km ceiling, 22 km reach; thrust and drag set to give that speed. Estimated.
    id: 'sa-n-1', name: 'Kashin M-1 Volna (SA-N-1)', symbol: 'KN', guidanceMode: 'command', eccmLevel: 0.30,
    loft: { minRangeM: 9_000, apexAngleDeg: 18, diveRangeM: 6_000 },
    channels: 1, salvoSize: 2, salvoSpacingS: 2.7, maxAltM: 14_000, lengthM: 5.9, diameterM: 0.42, reliability: REL_SOV_EARLY,
    requiresRadarType: null, minRangeM: 2800, maxRangeM: 22_000, reactionTimeS: 30, lockTimeS: 6.2, reloadS: 19, ammo: 4,
    sectorHalfDeg: 22, dishSlewDegS: 20, coldSurpriseS: 6.0, maxElevDeg: 72,
    radar: {
      kind: 'radar', band: 'radar-x', fovDeg: 360, gimbalDeg: 90, trackRateDegS: 26, memoryS: 1.6, settleS: 0.6,
      acquireSnr: 1.0, loseSnr: 0.55, noiseDeg: 0.58, refRangeM: 28_000,
      radar: { notchMs: 30, clutterElevDeg: 3.2, maxRangeM: 30_000, clutterLossDb: 12, multipathAltM: 120, multipathNoiseDeg: 2.5, minAltM: 100, jamFactor: 1.35 },
    },
    flight: { launchMassKg: 980, propellantKg: 415, boostThrustN: 140_000, boostTimeS: 3.5, sustainThrustN: 20_000, sustainTimeS: 20, refAreaM2: 0.14, cdMach: [[0, 0.4], [1, 0.72], [2.6, 0.5]], cnAlphaPerRad: 16, cnMax: 9, maxG: 12, navGain: 3.0, maxFlightS: 36, minSpeedMs: 200, tauS: 0.56, apn: false },
    proximityM: 16, warheadDamage: 72, warhead: samWarhead(60),
  },
  'ship-krivak': {
    // Close-in Krivak I/II escort: M-4 Osa-M (SA-N-4 Gecko), 12 km range, 25 m floor, single-channel Pop Group
    id: 'sa-n-4', name: 'Krivak M-4 Osa-M (SA-N-4)', symbol: 'FK', guidanceMode: 'command-eo', eccmLevel: 0.46, seaImageChance: 0.50,
    channels: 1, salvoSize: 2, salvoSpacingS: 2.2, maxAltM: 5_000, lengthM: 3.16, diameterM: 0.21, reliability: REL_SOV_MID,
    requiresRadarType: null, minRangeM: 1500, maxRangeM: 12_000, opticalBackup: OSA_OPTICAL, reactionTimeS: 26, lockTimeS: 4.8, reloadS: 14, ammo: 6,
    sectorHalfDeg: 25, dishSlewDegS: 35, coldSurpriseS: 5.0, recedingRangeFloor: 0.38, maxElevDeg: 75,
    radar: {
      kind: 'radar', band: 'radar-x', fovDeg: 360, gimbalDeg: 90, trackRateDegS: 38, memoryS: 1.5, settleS: 0.5,
      acquireSnr: 1.0, loseSnr: 0.5, noiseDeg: 0.46, refRangeM: 18_000,
      radar: { notchMs: 22, clutterElevDeg: 2.5, maxRangeM: 20_000, clutterLossDb: 8, multipathAltM: 55, multipathNoiseDeg: 2.2, minAltM: 25, jamFactor: 1.15 },
    },
    flight: { launchMassKg: 130, propellantKg: 48, boostThrustN: 22_000, boostTimeS: 2.5, sustainThrustN: 4200, sustainTimeS: 9.0, refAreaM2: 0.034, cdMach: [[0, 0.45], [1, 0.88], [2.4, 0.65]], cnAlphaPerRad: 20, cnMax: 10, maxG: 15, navGain: 3.3, maxFlightS: 24, minSpeedMs: 170, tauS: 0.35, apn: false },
    proximityM: 12, warheadDamage: 55, warhead: samWarhead(19),
  },
};

/** Close-in SA-N-4 Osa-M backup spec for Kiev-class when low-flying TSR-2 presses inside 12 km (below SA-N-3 100 m floor). */
const KIEV_OSA_BACKUP: SamSystemSpec = {
  ...SAM_CATALOG['ship-krivak']!,
  coldSurpriseS: 4.5,
  name: 'Kiev M-4 Osa-M (SA-N-4)',
  symbol: 'KV',
};

/** Live NATO Western Airfield SAM batteries (MIM-23B Improved HAWK & RAF Regiment BAe Rapier FS.B2). */
export const NATO_SAM_CATALOG: Record<string, SamSystemSpec> = {
  'ihawk-launcher': {
    id: 'mim-23b', name: 'MIM-23B Improved HAWK', symbol: 'HK', guidanceMode: 'sarh', eccmLevel: 0.84,
    loft: { minRangeM: 11_000, apexAngleDeg: 24, diveRangeM: 8_000 },
    channels: 2, salvoSize: 2, salvoSpacingS: 2.4, maxAltM: 18_000, lengthM: 5.08, diameterM: 0.37, reliability: REL_NATO_MODERN,
    requiresRadarType: 'ihawk-radar', minRangeM: 2500, maxRangeM: 40_000, reactionTimeS: 20, lockTimeS: 4.0, reloadS: 14, ammo: 6,
    sectorHalfDeg: 45, dishSlewDegS: 35, coldSurpriseS: 2.5, maxElevDeg: 78,
    radar: {
      kind: 'radar', band: 'radar-x', fovDeg: 360, gimbalDeg: 90, trackRateDegS: 38, memoryS: 2.2, settleS: 0.45,
      acquireSnr: 1.0, loseSnr: 0.45, noiseDeg: 0.14, refRangeM: 44_000,
      radar: { notchMs: 18, clutterElevDeg: 2.0, maxRangeM: 46_000, dopplerGateMs: 14, clutterLossDb: 7, multipathAltM: 55, multipathNoiseDeg: 1.5, minAltM: 35, jamFactor: 0.45 },
    },
    flight: { launchMassKg: 627, propellantKg: 345, boostThrustN: 74_000, boostTimeS: 5.5, sustainThrustN: 18_500, sustainTimeS: 16.0, refAreaM2: 0.108, cdMach: [[0, 0.40], [1, 0.78], [2.7, 0.55]], cnAlphaPerRad: 22, cnMax: 14, maxG: 22, navGain: 4.1, maxFlightS: 48, minSpeedMs: 220, tauS: 0.22, apn: true },
    proximityM: 28, warheadDamage: 110, warhead: samWarhead(74),
  },
  'rapier-launcher': {
    id: 'rapier-fsb2', name: 'BAe Rapier FS.B2', symbol: 'RP', guidanceMode: 'command-eo', eccmLevel: 0.78,
    channels: 1, salvoSize: 2, salvoSpacingS: 2.0, maxAltM: 4_500, lengthM: 2.24, diameterM: 0.13, reliability: REL_NATO_SHORAD,
    requiresRadarType: null, minRangeM: 600, maxRangeM: 8_500, opticalBackup: { errorMrad: 1.1, lagS: 0.35 }, reactionTimeS: 6, lockTimeS: 3.5, reloadS: 10, ammo: 8,
    sectorHalfDeg: 35, dishSlewDegS: 45, coldSurpriseS: 2.0, maxElevDeg: 80,
    radar: {
      kind: 'radar', band: 'radar-x', fovDeg: 360, gimbalDeg: 90, trackRateDegS: 45, memoryS: 1.5, settleS: 0.35,
      acquireSnr: 1.0, loseSnr: 0.5, noiseDeg: 0.20, refRangeM: 12_000,
      radar: { notchMs: 18, clutterElevDeg: 1.5, maxRangeM: 12_000, clutterLossDb: 6, multipathAltM: 25, multipathNoiseDeg: 1.2, minAltM: 15, jamFactor: 0.55 },
    },
    flight: { launchMassKg: 45, propellantKg: 21, boostThrustN: 14_000, boostTimeS: 2.2, sustainThrustN: 3400, sustainTimeS: 6.5, refAreaM2: 0.015, cdMach: [[0, 0.44], [1, 0.85], [2.4, 0.62]], cnAlphaPerRad: 22, cnMax: 14, maxG: 24, navGain: 4.2, maxFlightS: 18, minSpeedMs: 180, tauS: 0.18, apn: true },
    proximityM: 6, warheadDamage: 85, warhead: { totalMassKg: 1.4, explosiveKgTnt: 0.5, fragments: { count: 260, massG: 4, speedMs: 1300 }, sprayHalfAngleDeg: 45, internal: true }, contactFuzed: true,
  },
};

export interface HostileSamMissile {
  id: string;
  shooterUid: string;
  targetId: string;
  spec: SamSystemSpec;
  st: MissileFlightState;
  prevPos: Vec3;
  guideU: Vec3 | null;
  guideUTruth?: Vec3 | null;
  guideUMeas?: Vec3 | null;
  guideOmega: Vec3;
  guideNoise?: Vec3;
  prevTgtVel?: Vec3 | null;
  tgtAccel?: Vec3;
  coldLaunchS?: number;
  /** A vertical launch has finished tipping over towards its target. */
  turnedOver?: boolean;
  turnoverEndS?: number;
  defectKind?: SamDefectKind;
  defectAtS?: number | null;
  defectTriggered?: boolean;
  defectTurnAxis?: Vec3;
  done: boolean;
  lostTrackS: number;
  decoyedChaffId?: string | null;
  decoyedFlareId?: string | null;
  decoyedUntilS?: number;
  /** A heat-seeking round that ignores flares. Rolled the first time a flare could fool it. */
  flareProof?: boolean;
  /** Decided once, close to a low target over the sea: does this round follow the reflection instead? */
  seaImage?: boolean;
  /** Hand-tracking error across and up, as multiples of the system's typical error. Rolled when the crew first goes to the optical sight. */
  opticalErr?: { across: number; up: number };
  /** The target's velocity as the operator's hand has caught up with it. */
  opticalVel?: Vec3;
}

export interface FriendlySamMissile extends HostileSamMissile {
  team: 'blue';
}

export interface SamSiteState {
  /** The target the battery has already fired at and is still holding: a follow-up shot needs only the lock time. */
  engagedTargetId?: string | null;
  /** Grace countdown (s) keeping `engagedTargetId` alive across brief post-launch clutter drops. */
  engagedHoldS?: number;
  uid: string;
  spec: SamSystemSpec;
  ammoLeft: number;
  lockS: number;
  cooldownS: number;
  locking: boolean;
  lockedTargetId?: string | null;
  salvoQueued?: number;
  salvoTargetId?: string | null;
  salvoTimerS?: number;
  /** Mission time (s) until which this site's fire-control radar is shut down in defensive EMCON (SEAD ALARM suppression). */
  suppressedUntilS?: number;
  /** True once post-salvo shoot-and-scoot discipline check has been evaluated for this TELAR. */
  scootRolled?: boolean;
  /** Current fire-control radar dish / phased-array face azimuth (radians clockwise from North). */
  dishAzRad?: number;
  /** Mission time (s) until which this SAM crew remains on combat alert from prior cueing/combat. */
  alertUntilS?: number;
  /** True when 1986 Kremniy-2/Parol IFF deconfliction is slowing lock due to a nearby Soviet fighter in the lane. */
  iffHesitating?: boolean;
  /** Candidate target IDs currently locked out of the site's active engagement sector. */
  sectorLockedOutIds?: Set<string>;
  /** Accumulated ARM incoming-beam threat exposure time (s) for EMCON blink response. */
  armDetectS?: number;
}

export interface SamIadsContext {
  isSiteCued: (uid: string, branch: SovietBranch, pos: Vec3) => boolean;
  /** Live Soviet aircraft positions for 1986 Kremniy-2/Parol IFF deconfliction hesitation. */
  redAircraftPositions?: ReadonlyArray<Vec3>;
  /** Positions of incoming enemy ordnance (Sea Eagle / ALARM / AGM) distracting ship/site fire control. */
  incomingOrdnancePositions?: ReadonlyArray<Vec3>;
  /** Recent explosion / combat positions alerting nearby batteries within 18 km. */
  alertPositions?: ReadonlyArray<Vec3>;
}

export interface NatoSamIadsContext {
  isSiteCued: (uid: string, pos: Vec3) => boolean;
  /** Live NATO aircraft positions for Mk XII Mode 4 IFF corridor deconfliction hesitation (+1.5 s). */
  blueAircraftPositions?: ReadonlyArray<Vec3>;
  /** Positions of incoming Soviet ordnance saturating battery fire control (+2.0 s inside 15 km). */
  incomingOrdnancePositions?: ReadonlyArray<Vec3>;
  /** Recent combat/impact alert positions within 18 km. */
  alertPositions?: ReadonlyArray<Vec3>;
  /** Emitted when an optical/EO SHORAD battery (`rapier-launcher`) spots/tracks a hostile aircraft. */
  onOpticalSpot?: (spot: {
    sourceUid: string;
    sourceName: string;
    sourceTypeId: string;
    sourcePos: Vec3;
    targetId: string;
    targetPos: Vec3;
    targetVel: Vec3;
    radarGuided: boolean;
  }) => void;
}

const TWO_PI = Math.PI * 2;
function wrapAzRad(a: number): number {
  let d = a % TWO_PI;
  if (d > Math.PI) d -= TWO_PI;
  if (d < -Math.PI) d += TWO_PI;
  return d;
}
function slewAzimuthRad(cur: number, target: number, maxStepRad: number): number {
  const diff = wrapAzRad(target - cur);
  if (Math.abs(diff) <= maxStepRad) return wrapAzRad(target);
  return wrapAzRad(cur + Math.sign(diff) * maxStepRad);
}

const isSamScooting = (g: GroundTarget): boolean =>
  Boolean(g.scoot && !g.scoot.done && (g.scoot.active || g.scoot.delayS <= 4.0));

export type SamEvent =
  | { kind: 'samLaunch'; time: number; missileId: string; shooterUid: string; targetId?: string; systemName: string; symbol: string; pos: Vec3; relBearingDeg: number }
  | { kind: 'samHit'; time: number; missileId: string; targetId?: string; systemName: string; pos: Vec3; vel?: Vec3; damage: number; rel?: Vec3; warhead?: WarheadSpec; contactFuzed?: boolean }
  | { kind: 'samMiss'; time: number; missileId: string; targetId?: string; systemName: string; pos: Vec3; reason: string; defect?: SamDefectKind };

export type FriendlySamEvent =
  | { kind: 'natoSamLaunch'; time: number; missileId: string; shooterUid: string; systemName: string; targetId: string; pos: Vec3 }
  | { kind: 'natoSamHit'; time: number; missileId: string; systemName: string; targetId: string; pos: Vec3; vel?: Vec3; damage: number; rel?: Vec3; warhead?: WarheadSpec; contactFuzed?: boolean };

export interface SamWezResult {
  inWez: boolean;
  inRne: boolean;
  rMaxEff: number;
  closingMs: number;
}

/** Kinematic SAM Launch Envelope (AGL floor, ceiling, cone-of-silence elevation limit, closure-scaled reach, and No-Escape Zone). */
export function evaluateSamWez(
  spec: SamSystemSpec,
  origin: Vec3,
  targetPos: Vec3,
  targetVel: Vec3,
  targetGroundM = 0,
): SamWezResult {
  const rel = sub(targetPos, origin);
  const R = length(rel);
  const u = scale(rel, 1 / Math.max(R, 1));
  const closingMs = -dot(targetVel, u);
  const minAlt = spec.radar.radar?.minAltM ?? 0;
  const targetAgl = Math.max(0, targetPos.z - targetGroundM);
  const altOk = targetAgl >= minAlt && targetPos.z <= spec.maxAltM;
  const elevDeg = Math.asin(clamp(u.z, -1, 1)) / DEG;
  const elevOk = elevDeg <= (spec.maxElevDeg ?? 82);
  const recFloor = spec.recedingRangeFloor ?? 0.58;
  const slopeDiv = closingMs < 0 ? 800 : 1400;
  const rMaxEff = clamp(
    spec.maxRangeM * clamp(0.92 + closingMs / slopeDiv, recFloor, 1.12),
    spec.minRangeM,
    spec.maxRangeM * 1.05,
  );
  const inWez = altOk && elevOk && R >= spec.minRangeM && R <= rMaxEff;
  const rNe = rMaxEff * 0.68;
  return {
    inWez,
    inRne: inWez && R <= rNe,
    rMaxEff,
    closingMs,
  };
}

export interface SamTargetCandidate {
  id: string;
  obj: SensedObject;
  damageSpec?: DamageSpec | null;
}

const NOISE_TAU_S = 0.35;
const MAX_HOSTILE_AIRBORNE = 6;
const MAX_FRIENDLY_AIRBORNE = 4;

/** Shared segment-vs-airframe-box check for direct missile skin contact (body axes). */
function checkAirframeBoxHit(
  prevWorld: Vec3,
  nowWorld: Vec3,
  tgtPos: Vec3,
  tgtPrevPos: Vec3,
  tgtQ: Quat,
  spec: DamageSpec,
): boolean {
  const a = qRotateInv(tgtQ, sub(prevWorld, tgtPrevPos));
  const b = qRotateInv(tgtQ, sub(nowWorld, tgtPos));
  for (const p of spec.parts) {
    if (segmentIntersectsBox(p.box, a, b) !== null) return true;
  }
  return false;
}

/** Compute effective radar/EO emitter mast height AGL+MSL for terrain LOS checks (avoids hillside self-occlusion). */
function samOriginOf(g: GroundTarget): Vec3 {
  const mastH = NAVAL_RADAR_SPECS[g.type.id]?.mastHeightM ?? Math.max(4, g.type.sizeM[2]);
  return { x: g.pos.x, y: g.pos.y, z: g.pos.z + mastH };
}

/** Track/acquire helper: uses passive IR (+ daylight photocontrast) for `guidanceMode === 'ir'`, otherwise `observeRadar`. */
function observeSamAcquisition(
  spec: SamSystemSpec,
  origin: Vec3,
  targetObj: SensedObject,
  env: SensorEnvironment,
  decoys: ReadonlyArray<Decoy> = [],
): { blocked: string | null; snr: number } {
  if (spec.guidanceMode === 'ir') {
    const det = observeHeat(spec.radar, origin, targetObj, env);
    let snr = det.obs.snr;
    let blocked = det.obs.blocked;
    const dayF = daylightVisualFactor(env.sunDir.z, (targetObj.engine?.reheat ?? 0) > 0.15);
    if (dayF >= 0.5 && (blocked === null || blocked === 'aspect') && det.obs.rangeM <= 3_800) {
      const losOk = !env.los || lineOfSight(env.los, origin, targetObj.pos, { k: K_OPTICAL }).clear;
      const visT = transmission(env.air, origin, targetObj.pos, 'visible').t;
      if (losOk && visT >= 0.35) {
        snr = Math.max(snr, 1.15);
        blocked = null;
      }
    }
    return { blocked, snr };
  }
  const det = observeRadar(spec.radar, origin, { x: 0, y: 0, z: 0 }, targetObj, env, true);
  let snr = det.obs.snr;
  let blocked = det.obs.blocked;
  if (blocked === null && decoys.length > 0) {
    const corridor = chaffCorridorAttenuation(origin, targetObj.pos, decoys, spec.radar.radar?.jamFactor ?? 0.85);
    if (corridor.snrScale < 1) snr *= corridor.snrScale;
  }
  if (spec.guidanceMode === 'command-eo' && (blocked !== null || snr < spec.radar.acquireSnr)) {
    const eoMaxM = 8_000 * daylightVisualFactor(env.sunDir.z, (targetObj.engine?.reheat ?? 0) > 0.15);
    const targetGround = env.los ? Math.max(env.los.heightAt(targetObj.pos.x, targetObj.pos.y), 0) : 0;
    const targetAgl = Math.max(0, targetObj.pos.z - targetGround);
    const minAlt = spec.radar.radar?.minAltM ?? 0;
    if (eoMaxM >= 500 && targetAgl >= minAlt && det.obs.rangeM <= eoMaxM) {
      const losOk = !env.los || lineOfSight(env.los, origin, targetObj.pos, { k: K_OPTICAL }).clear;
      const visT = transmission(env.air, origin, targetObj.pos, 'visible').t;
      if (losOk && visT >= 0.35) {
        snr = Math.max(snr, spec.radar.acquireSnr);
        blocked = null;
      }
    }
  }
  return { blocked, snr };
}

/** How long the battery must hold this target before it can launch. */
export function samNeedS(spec: SamSystemSpec, st: SamSiteState, targetId: string, cued: boolean): number {
  if (st.engagedTargetId === targetId) return spec.lockTimeS;
  return cued && spec.reactionCuedTimeS !== undefined ? spec.reactionCuedTimeS : spec.reactionTimeS;
}

/** A normally distributed number, mean 0, spread 1. */
const gauss = (rng: Rng): number => Math.sqrt(-2 * Math.log(Math.max(1e-9, 1 - rng.next()))) * Math.cos(2 * Math.PI * rng.next());

export class SamDefenseDirector {
  readonly sites = new Map<string, SamSiteState>();
  readonly missiles: HostileSamMissile[] = [];
  /** Live NATO airfield SAM missiles (MIM-23B I-HAWK & BAe Rapier) intercepting intruding Soviet aircraft. */
  readonly friendlySites = new Map<string, SamSiteState>();
  readonly friendlyMissiles: FriendlySamMissile[] = [];
  /** Scales lock time & reload (1.5 Cadet, 1.0 Normal, 0.8 Veteran, 0.65 Ace). */
  reactionScale = 1.0;
  /** Only scales the chance a Soviet ship's close-in defences stop an incoming anti-ship missile. Damage is the same at every difficulty. */
  lethalityScale = 1.0;
  /** Enables realistic 1986 SAM booster/guidance/fuze defects (set false only in deterministic kinematics unit tests). */
  enableDefects = true;
  /** Disabled on practice weapons range unless enabled by a campaign sortie. */
  enabled = false;
  /** True during Turn 1 Cold War exercise/shadowing overflight: Soviet fleet holds fire and does not lock/launch. */
  holdFire = false;
  /** Optional ISA temperature offset in kelvin (0 = standard). */
  deltaT = 0;

  private nextId = 1;
  private scanAccumS = 0;
  private friendlyScanAccumS = 0;

  /** IDs of hostile radar-guided sites currently guiding an active SAM missile in flight against `targetId` (default player `'me'`). Passive IR SAMs emit no RWR signal. */
  activeLaunchShooters(targetId: string = 'me'): Set<string> {
    const s = new Set<string>();
    for (const m of this.missiles) {
      if (!m.done && m.spec.guidanceMode !== 'ir' && (m.targetId === targetId || targetId === '*')) s.add(m.shooterUid);
    }
    return s;
  }

  /** IDs of hostile sites whose fire-control radar is actively locked onto `targetId` (for truthful RWR alerts). */
  activeLockingShooters(targetId: string = 'me'): Set<string> {
    const s = new Set<string>();
    for (const st of this.sites.values()) {
      if (st.locking && st.spec.guidanceMode !== 'ir' && st.lockedTargetId === targetId) s.add(st.uid);
    }
    for (const m of this.missiles) {
      if (!m.done && m.spec.guidanceMode !== 'ir' && m.targetId === targetId && m.lostTrackS <= 0.1) s.add(m.shooterUid);
    }
    return s;
  }

  /** IDs of hostile sites currently shut down in defensive EMCON under SEAD ALARM suppression. */
  suppressedShooters(nowS: number): Set<string> {
    const s = new Set<string>();
    for (const st of this.sites.values()) {
      if ((st.suppressedUntilS ?? 0) > nowS) s.add(st.uid);
    }
    return s;
  }

  /** Complete RWR truth state for all managed Soviet SAM launchers and dedicated fire-control radars. */
  rwrState(
    ground: ReadonlyArray<GroundTarget>,
    nowS: number,
    targetId: string = 'me',
  ): {
    locking: Set<string>;
    launching: Set<string>;
    suppressed: Set<string>;
    disabled: Set<string>;
    managed: Set<string>;
  } {
    const locking = this.activeLockingShooters(targetId);
    const launching = this.activeLaunchShooters(targetId);
    const suppressed = this.suppressedShooters(nowS);
    const disabled = new Set<string>();
    const managed = new Set<string>();

    const batteryRadars = new Set(Object.values(SAM_CATALOG).map((spec) => spec.requiresRadarType));
    for (const g of ground) {
      if (g.destroyed || g.burning || g.withdrawing || g.type.faction === 'nato') continue;
      if (batteryRadars.has(g.type.id)) managed.add(g.uid);
      const spec = SAM_CATALOG[g.type.id];
      if (!spec || spec.guidanceMode === 'ir') continue;
      managed.add(g.uid);
      if (!this.hasSupportingRadar(g, spec.requiresRadarType, ground) || isSamScooting(g)) {
        disabled.add(g.uid);
      }
      // The battery's fire-control radar locks on when one of its launchers does, never merely because the jet is near.
      if (spec.requiresRadarType) {
        for (const r of ground) {
          if (r.destroyed || r.type.id !== spec.requiresRadarType || Math.hypot(r.pos.x - g.pos.x, r.pos.y - g.pos.y) >= 3500) continue;
          if (locking.has(g.uid)) locking.add(r.uid);
          if (launching.has(g.uid)) launching.add(r.uid);
        }
      }
      // If a launcher is suppressed or its FCR radar is suppressed, mirror to matching nearby FCR radar / launcher
      if (spec.requiresRadarType && suppressed.has(g.uid)) {
        for (const r of ground) {
          if (!r.destroyed && r.type.id === spec.requiresRadarType && Math.hypot(r.pos.x - g.pos.x, r.pos.y - g.pos.y) < 3500) {
            suppressed.add(r.uid);
          }
        }
      }
    }
    return { locking, launching, suppressed, disabled, managed };
  }

  /** Known unsuppressed hostile SAM threat rings for tactical avoidance by NATO AI flights & wingmen. */
  liveThreatZones(
    ground: ReadonlyArray<GroundTarget>,
    nowS: number,
  ): Array<{ uid: string; pos: Vec3; maxRangeM: number; minAltM: number; maxAltM: number; lockingTargetId: string | null }> {
    return this.collectThreatZones(ground, nowS, 'red');
  }

  /** Known live NATO airfield SAM threat rings (MIM-23B I-HAWK, BAe Rapier) for tactical avoidance by Soviet AI flights. */
  liveFriendlyThreatZones(
    ground: ReadonlyArray<GroundTarget>,
    nowS: number,
  ): Array<{ uid: string; pos: Vec3; maxRangeM: number; minAltM: number; maxAltM: number; lockingTargetId: string | null }> {
    return this.collectThreatZones(ground, nowS, 'nato');
  }

  private collectThreatZones(
    ground: ReadonlyArray<GroundTarget>,
    nowS: number,
    side: 'red' | 'nato',
  ): Array<{ uid: string; pos: Vec3; maxRangeM: number; minAltM: number; maxAltM: number; lockingTargetId: string | null }> {
    const out: Array<{ uid: string; pos: Vec3; maxRangeM: number; minAltM: number; maxAltM: number; lockingTargetId: string | null }> = [];
    if (!this.enabled || this.holdFire) return out;
    const isNato = side === 'nato';
    const catalog = isNato ? NATO_SAM_CATALOG : SAM_CATALOG;
    const siteMap = isNato ? this.friendlySites : this.sites;
    for (const g of ground) {
      if (g.destroyed || g.burning || g.withdrawing) continue;
      if (isNato ? g.type.faction !== 'nato' : g.type.faction === 'nato') continue;
      const spec = catalog[g.type.id];
      if (!spec) continue;
      const st = siteMap.get(g.uid);
      if (!isNato && isSamScooting(g)) continue;
      if (st && ((!isNato && (st.suppressedUntilS ?? 0) > nowS) || st.ammoLeft <= 0)) continue;
      if (!this.hasSupportingRadar(g, spec.requiresRadarType, ground)) continue;
      out.push({
        uid: g.uid,
        pos: g.pos,
        maxRangeM: spec.maxRangeM,
        minAltM: spec.radar.radar?.minAltM ?? 0,
        maxAltM: spec.maxAltM,
        lockingTargetId: st?.locking ? (st.lockedTargetId ?? null) : null,
      });
    }
    return out;
  }

  /**
   * Suppress hostile SAM & warship fire-control radars within `radiusM` of `(centerX, centerY)` until `nowS + durationS`.
   * Models Soviet SAM crews executing defensive EMCON radar shutdown when an AI SEAD flight fires BAe ALARM missiles!
   */
  suppressArea(
    centerX: number,
    centerY: number,
    radiusM: number,
    nowS: number,
    durationS: number,
    ground: ReadonlyArray<GroundTarget>,
  ): { suppressedCount: number; suppressedNames: string[] } {
    const until = nowS + Math.max(10, durationS);
    const suppressedNames: string[] = [];
    for (const g of ground) {
      if (g.destroyed || g.burning || g.withdrawing || g.type.faction === 'nato') continue;
      const baseSpec = SAM_CATALOG[g.type.id];
      if (!baseSpec || baseSpec.guidanceMode === 'ir') continue;
      if (Math.hypot(g.pos.x - centerX, g.pos.y - centerY) > radiusM) continue;
      let st = this.sites.get(g.uid);
      if (!st) {
        st = { uid: g.uid, spec: baseSpec, ammoLeft: baseSpec.ammo, lockS: 0, cooldownS: 3, locking: false, lockedTargetId: null, salvoQueued: 0, salvoTargetId: null, salvoTimerS: 0, suppressedUntilS: until };
        this.sites.set(g.uid, st);
      } else {
        st.suppressedUntilS = Math.max(st.suppressedUntilS ?? 0, until);
        st.lockS = 0;
        st.locking = false;
        st.lockedTargetId = null;
        st.salvoQueued = 0;
        st.salvoTargetId = null;
      }
      suppressedNames.push(baseSpec.name);
      // Also mark dedicated FCR radars (SA-10 / SA-6) within range as suppressed in RWR truth state
      if (baseSpec.requiresRadarType) {
        for (const r of ground) {
          if (r.destroyed || r.type.id !== baseSpec.requiresRadarType) continue;
          if (Math.hypot(r.pos.x - g.pos.x, r.pos.y - g.pos.y) < 3500) {
            const rst = this.sites.get(r.uid);
            if (!rst) {
              this.sites.set(r.uid, {
                uid: r.uid,
                spec: baseSpec,
                ammoLeft: 0,
                lockS: 0,
                cooldownS: 3,
                locking: false,
                lockedTargetId: null,
                salvoQueued: 0,
                salvoTargetId: null,
                salvoTimerS: 0,
                suppressedUntilS: until,
              });
            } else {
              rst.suppressedUntilS = Math.max(rst.suppressedUntilS ?? 0, until);
            }
          }
        }
      }
    }
    return { suppressedCount: suppressedNames.length, suppressedNames };
  }

  /** Remaining seconds of active SEAD EMCON radar suppression across the theater (0 if no SAMs are currently suppressed). */
  activeSuppressionRemainingS(nowS: number): number {
    let best = 0;
    for (const st of this.sites.values()) {
      const rem = (st.suppressedUntilS ?? 0) - nowS;
      if (rem > best) best = rem;
    }
    return best;
  }

  /** True if a specific SAM site is currently shut down under SEAD radar suppression. */
  isSuppressed(uid: string, nowS: number): boolean {
    const st = this.sites.get(uid);
    return Boolean(st && (st.suppressedUntilS ?? 0) > nowS);
  }

  /**
   * Model Soviet SAM operators detecting incoming anti-radiation missiles (BAe ALARM) inside 28 km
   * and executing defensive EMCON radar blink (~55% probability per ARM exposure window for 25 s).
   */
  stepArmBlink(
    armMissiles: ReadonlyArray<{ pos: Vec3; vel: Vec3 }>,
    timeS: number,
    dt: number,
    ground: ReadonlyArray<GroundTarget>,
    rng: Rng,
    los: LosTerrain | null,
  ): void {
    if (!this.enabled || this.holdFire) return;
    for (const g of ground) {
      if (g.destroyed || g.burning || g.withdrawing || g.type.faction === 'nato') continue;
      const baseSpec = SAM_CATALOG[g.type.id];
      if (!baseSpec || baseSpec.guidanceMode === 'ir') continue;

      let st = this.sites.get(g.uid);
      if (!st) {
        st = {
          uid: g.uid,
          spec: baseSpec,
          ammoLeft: baseSpec.ammo,
          lockS: 0,
          cooldownS: 3,
          locking: false,
          lockedTargetId: null,
          salvoQueued: 0,
          salvoTargetId: null,
          salvoTimerS: 0,
          dishAzRad: g.headingRad,
        };
        this.sites.set(g.uid, st);
      }
      if ((st.suppressedUntilS ?? 0) > timeS) continue;

      let closingArm = false;
      for (const arm of armMissiles) {
        const toSite = sub(g.pos, arm.pos);
        const dist = length(toSite);
        if (dist > 28_000 || dist < 100) continue;
        if (
          dot(scale(toSite, 1 / dist), normalize(arm.vel)) > 0.5
          && (!los || lineOfSight(los, { x: g.pos.x, y: g.pos.y, z: g.pos.z + Math.max(4, g.type.sizeM[2]) }, arm.pos, { k: K_RADAR }).clear)
        ) {
          closingArm = true;
          break;
        }
      }
      if (!closingArm) {
        st.armDetectS = 0;
        continue;
      }
      if ((st.armDetectS ?? 0) < 0) continue;
      st.armDetectS = (st.armDetectS ?? 0) + dt;
      if (st.armDetectS >= 4.5) {
        if (rng.chance(0.55)) {
          const until = timeS + 25;
          st.suppressedUntilS = Math.max(st.suppressedUntilS ?? 0, until);
          st.lockS = 0;
          st.locking = false;
          st.lockedTargetId = null;
          st.salvoQueued = 0;
          st.salvoTargetId = null;
          st.iffHesitating = false;
          st.armDetectS = 0;
          if (baseSpec.requiresRadarType) {
            for (const r of ground) {
              if (r.destroyed || r.type.id !== baseSpec.requiresRadarType) continue;
              if (Math.hypot(r.pos.x - g.pos.x, r.pos.y - g.pos.y) < 3500) {
                const rst = this.sites.get(r.uid);
                if (!rst) {
                  this.sites.set(r.uid, {
                    uid: r.uid,
                    spec: baseSpec,
                    ammoLeft: 0,
                    lockS: 0,
                    cooldownS: 3,
                    locking: false,
                    lockedTargetId: null,
                    salvoQueued: 0,
                    salvoTargetId: null,
                    salvoTimerS: 0,
                    suppressedUntilS: until,
                  });
                } else {
                  rst.suppressedUntilS = Math.max(rst.suppressedUntilS ?? 0, until);
                }
              }
            }
          }
        } else {
          // Wait out this ARM approach rather than re-rolling every tick
          st.armDetectS = -20;
        }
      }
    }
  }

  findSupportingRadar(site: GroundTarget, radarType: string | null, all: ReadonlyArray<GroundTarget>): GroundTarget | null {
    if (!radarType) return null;
    let best: GroundTarget | null = null;
    let bestDist = 3500;
    for (const g of all) {
      if (g.destroyed || g.type.id !== radarType) continue;
      const d = Math.hypot(g.pos.x - site.pos.x, g.pos.y - site.pos.y);
      if (d < bestDist) {
        bestDist = d;
        best = g;
      }
    }
    return best;
  }

  hasSupportingRadar(site: GroundTarget, radarType: string | null, all: ReadonlyArray<GroundTarget>): boolean {
    if (!radarType) return true;
    return this.findSupportingRadar(site, radarType, all) !== null;
  }

  private radarOriginOf(site: GroundTarget, spec: SamSystemSpec, all: ReadonlyArray<GroundTarget>): Vec3 {
    if (spec.requiresRadarType) {
      const r = this.findSupportingRadar(site, spec.requiresRadarType, all);
      if (r) return samOriginOf(r);
    }
    return samOriginOf(site);
  }

  private rollDefect(spec: SamSystemSpec, rng: Rng): { kind: SamDefectKind; atS: number | null; turnAxis?: Vec3 } {
    if (!this.enableDefects) return { kind: 'none', atS: null };
    const r = spec.reliability;
    if (rng.chance(r.ignitionFailProb)) {
      return { kind: 'ignition', atS: spec.verticalLaunch ? 0 : 0.4 + rng.next() * 0.45 };
    }
    if (rng.chance(r.guidanceFailProb)) {
      const axis = normalize({
        x: (rng.next() - 0.5) || 0.2,
        y: (rng.next() - 0.5) || -0.3,
        z: (rng.next() - 0.5) * 0.5,
      });
      return { kind: 'guidance', atS: 2.0 + rng.next() * 5.0, turnAxis: axis };
    }
    if (rng.chance(r.fuzeFailProb)) {
      if (rng.chance(0.5)) return { kind: 'fuze-dud', atS: null };
      return { kind: 'fuze-early', atS: 2.5 + rng.next() * 5.5 };
    }
    return { kind: 'none', atS: null };
  }

  private spawnHostileSam(
    time: number,
    g: GroundTarget,
    spec: SamSystemSpec,
    st: SamSiteState,
    origin: Vec3,
    target: SensedObject,
    player: SensedObject,
    rng: Rng,
    events: SamEvent[],
  ): void {
    st.ammoLeft--;
    const rel = sub(target.pos, origin);
    const R = Math.max(length(rel), 1);
    const toP = scale(rel, 1 / R);
    const horiz = Math.hypot(rel.x, rel.y);
    const isCold = Boolean(spec.verticalLaunch);
    let launchDir: Vec3;
    if (isCold) {
      launchDir = { x: 0, y: 0, z: 1 };
    } else if (spec.guidanceMode === 'ir' || spec.guidanceMode === 'command-eo') {
      const elev = Math.atan2(rel.z, Math.max(horiz, 1));
      const pitch = spec.guidanceMode === 'ir'
        ? clamp(Math.max(elev + 2 * DEG, 6 * DEG), 6 * DEG, 80 * DEG)
        : clamp(Math.max(elev + 4 * DEG, 10 * DEG), 10 * DEG, 80 * DEG);
      const hUx = horiz > 1e-3 ? rel.x / horiz : 1;
      const hUy = horiz > 1e-3 ? rel.y / horiz : 0;
      launchDir = { x: hUx * Math.cos(pitch), y: hUy * Math.cos(pitch), z: Math.sin(pitch) };
    } else {
      launchDir = normalize({ x: toP.x, y: toP.y, z: Math.max(toP.z + 0.35, 0.45) });
    }
    const startSpeed = isCold ? 44 : 90;
    const mId = `sam-${this.nextId++}`;
    const mst = newMissileFlight(spec.flight, { x: origin.x, y: origin.y, z: origin.z + 3 }, scale(launchDir, startSpeed));
    if (isCold) mst.motorOn = false;
    const defect = this.rollDefect(spec, rng);
    this.missiles.push({
      id: mId,
      shooterUid: g.uid,
      targetId: target.id,
      spec,
      st: mst,
      prevPos: { ...mst.pos },
      guideU: toP,
      guideUTruth: toP,
      guideOmega: { x: 0, y: 0, z: 0 },
      guideNoise: { x: 0, y: 0, z: 0 },
      coldLaunchS: isCold ? 0.75 : 0,
      defectKind: defect.kind,
      defectAtS: defect.atS,
      defectTriggered: false,
      defectTurnAxis: defect.turnAxis,
      done: false,
      lostTrackS: 0,
    });
    const body = qRotateInv(player.q, normalize(sub(origin, player.pos)));
    const relBearingDeg = Math.atan2(body.y, body.x) / DEG;
    events.push({
      kind: 'samLaunch',
      time,
      missileId: mId,
      shooterUid: g.uid,
      targetId: target.id,
      systemName: spec.name,
      symbol: spec.symbol,
      pos: origin,
      relBearingDeg,
    });
  }

  step(
    dt: number,
    time: number,
    player: SensedObject,
    ground: ReadonlyArray<GroundTarget>,
    decoys: ReadonlyArray<Decoy>,
    env: SensorEnvironment,
    groundAt: (x: number, y: number) => number,
    rng: Rng,
    alliedTargets?: ReadonlyArray<{ id: string; obj: SensedObject; damageSpec?: DamageSpec | null }>,
    playerDamageSpec?: DamageSpec | null,
    iadsCtx?: SamIadsContext,
  ): SamEvent[] {
    const events: SamEvent[] = [];
    if (!this.enabled || this.holdFire) return events;

    const candidates: SamTargetCandidate[] = [
      { id: player.id || 'me', obj: player, damageSpec: playerDamageSpec },
    ];
    if (alliedTargets) {
      for (const a of alliedTargets) {
        candidates.push({ id: a.id, obj: a.obj, damageSpec: a.damageSpec });
      }
    }
    const candidateById = new Map(candidates.map((c) => [c.id, c]));

    // 1. Scan & launch from live Soviet SAMs / warships at 2 Hz
    this.scanAccumS += dt;
    if (this.scanAccumS >= 0.5) {
      const stepS = this.scanAccumS;
      this.scanAccumS = 0;
      for (const g of ground) {
        if (g.destroyed || g.burning || g.withdrawing || g.type.faction === 'nato') continue;
        const baseSpec = SAM_CATALOG[g.type.id];
        if (!baseSpec) continue;
        const origin = samOriginOf(g);

        // Kiev switches to close-in SA-N-4 Osa-M when a low-flying attacker enters Pop Group range and no high-altitude target requires SA-N-3.
        let useKievOsa = false;
        if (g.type.id === 'ship-kiev') {
          let hasLowClose = false;
          let hasHighPriority = this.missiles.some((m) => !m.done && m.shooterUid === g.uid && m.spec.id === 'sa-n-3');
          const osaTrackRangeM = KIEV_OSA_BACKUP.maxRangeM * SAM_TRACK_RANGE_FACTOR;
          const stExisting = this.sites.get(g.uid);
          const existingId = stExisting?.lockedTargetId ?? stExisting?.engagedTargetId ?? null;
          for (const cand of candidates) {
            const dCand = length(sub(cand.obj.pos, origin));
            const candGnd = env.los
              ? Math.max(env.los.heightAt(cand.obj.pos.x, cand.obj.pos.y), 0)
              : Math.max(groundAt(cand.obj.pos.x, cand.obj.pos.y), 0);
            const candAgl = Math.max(0, cand.obj.pos.z - candGnd);
            if (candAgl < 100 && dCand <= osaTrackRangeM) hasLowClose = true;
            if (candAgl >= 100 && cand.obj.pos.z <= baseSpec.maxAltM && (dCand <= baseSpec.maxRangeM || cand.id === existingId)) {
              hasHighPriority = true;
            }
          }
          useKievOsa = hasLowClose && !hasHighPriority;
        }
        const spec = useKievOsa ? KIEV_OSA_BACKUP : baseSpec;
        const radarOrigin = this.radarOriginOf(g, spec, ground);

        let st = this.sites.get(g.uid);
        if (!st) {
          st = {
            uid: g.uid,
            spec,
            ammoLeft: baseSpec.ammo,
            lockS: 0,
            cooldownS: 3,
            locking: false,
            lockedTargetId: null,
            salvoQueued: 0,
            salvoTargetId: null,
            salvoTimerS: 0,
            dishAzRad: g.headingRad,
          };
          this.sites.set(g.uid, st);
        }
        st.spec = spec;
        st.dishAzRad ??= g.headingRad;
        if (st.cooldownS > 0) st.cooldownS = Math.max(0, st.cooldownS - stepS);
        if (st.salvoTimerS && st.salvoTimerS > 0) st.salvoTimerS = Math.max(0, st.salvoTimerS - stepS);

        // Defensive EMCON shutdown when suppressed by friendly SEAD ALARM push!
        if ((st.suppressedUntilS ?? 0) > time) {
          st.lockS = 0;
          st.locking = false;
          st.lockedTargetId = null;
          st.salvoQueued = 0;
          st.salvoTargetId = null;
          st.iffHesitating = false;
          continue;
        }
        if (st.ammoLeft <= 0 || !this.hasSupportingRadar(g, spec.requiresRadarType, ground) || isSamScooting(g)) {
          st.lockS = 0;
          st.locking = false;
          st.lockedTargetId = null;
          st.salvoQueued = 0;
          st.salvoTargetId = null;
          st.iffHesitating = false;
          continue;
        }
        // Slow mobile SAM shoot-and-scoot: after finishing guiding a salvo, 60% of crews stow radar (18-32 s) and relocate
        if (
          isMobileSamType(g.type.id)
          && !g.scoot
          && !st.scootRolled
          && st.ammoLeft < st.spec.ammo
          && (st.salvoQueued ?? 0) === 0
          && !this.missiles.some((m) => !m.done && m.shooterUid === g.uid)
        ) {
          st.scootRolled = true;
          if (rng.chance(0.60)) {
            scheduleMobileSamScoot(g, ground, groundAt, rng, 18, 32);
          }
        }

        // Check queued follow-up shot in a 2-missile shoot-shoot salvo
        if ((st.salvoQueued ?? 0) > 0 && (st.salvoTimerS ?? 0) <= 0 && st.salvoTargetId) {
          const salvoCand = candidateById.get(st.salvoTargetId);
          if (salvoCand && this.missiles.length < MAX_HOSTILE_AIRBORNE && st.ammoLeft > 0) {
            const det = observeSamAcquisition(spec, radarOrigin, salvoCand.obj, env, decoys);
            const salvoGnd = env.los
              ? Math.max(env.los.heightAt(salvoCand.obj.pos.x, salvoCand.obj.pos.y), 0)
              : Math.max(groundAt(salvoCand.obj.pos.x, salvoCand.obj.pos.y), 0);
            const wez = evaluateSamWez(spec, origin, salvoCand.obj.pos, salvoCand.obj.vel, salvoGnd);
            if (det.blocked === null && det.snr >= spec.radar.loseSnr && wez.inWez) {
              this.spawnHostileSam(time, g, spec, st, origin, salvoCand.obj, player, rng, events);
              st.alertUntilS = time + 180;
              st.salvoQueued!--;
              st.salvoTimerS = spec.salvoSpacingS;
            } else {
              st.salvoQueued = 0;
              st.salvoTargetId = null;
            }
          } else {
            st.salvoQueued = 0;
            st.salvoTargetId = null;
          }
        }

        // Track active engagement dish azimuth & sector lockout (Moskva Top Dome / Flap Lid / Fire Dome effect)
        const sectorHalfDeg = spec.sectorHalfDeg ?? 35;
        const dishSlewDegS = spec.dishSlewDegS ?? 25;
        const coldSurpriseS = spec.coldSurpriseS ?? 5.0;
        const activeOnSite = new Set(this.missiles.filter((m) => !m.done && m.shooterUid === g.uid).map((m) => m.targetId));
        if ((st.engagedHoldS ?? 0) > 0) st.engagedHoldS = Math.max(0, (st.engagedHoldS ?? 0) - stepS);
        const committedTargetId = activeOnSite.values().next().value ?? (st.locking ? st.lockedTargetId : null) ?? null;
        const committedCand = committedTargetId ? candidateById.get(committedTargetId) : undefined;
        const hasCommittedSector = Boolean(committedCand && (activeOnSite.size > 0 || st.locking));
        if (committedCand && hasCommittedSector) {
          const engagedAz = Math.atan2(committedCand.obj.pos.x - origin.x, committedCand.obj.pos.y - origin.y);
          st.dishAzRad = slewAzimuthRad(st.dishAzRad, engagedAz, dishSlewDegS * DEG * stepS);
        }
        st.sectorLockedOutIds = new Set<string>();

        // Select best valid NATO target (player or allied aircraft) observable by radar & inside active sector
        let chosen: { cand: SamTargetCandidate; wez: SamWezResult; dist: number; inFlightCount: number; azRad: number } | null = null;
        let bestScore = Infinity;

        for (const cand of candidates) {
          const d = length(sub(cand.obj.pos, origin));
          if (d < spec.minRangeM || d > spec.maxRangeM * SAM_TRACK_RANGE_FACTOR || cand.obj.pos.z > spec.maxAltM) continue;
          const candAz = Math.atan2(cand.obj.pos.x - origin.x, cand.obj.pos.y - origin.y);
          if (hasCommittedSector && cand.id !== committedTargetId) {
            const offSectorDeg = Math.abs(wrapAzRad(candAz - st.dishAzRad)) / DEG;
            if (offSectorDeg > sectorHalfDeg) {
              st.sectorLockedOutIds.add(cand.id);
              continue;
            }
          }
          const det = observeSamAcquisition(spec, radarOrigin, cand.obj, env, decoys);
          if (det.blocked !== null || det.snr < spec.radar.acquireSnr) continue;
          const candGnd = env.los
            ? Math.max(env.los.heightAt(cand.obj.pos.x, cand.obj.pos.y), 0)
            : Math.max(groundAt(cand.obj.pos.x, cand.obj.pos.y), 0);
          const wez = evaluateSamWez(spec, origin, cand.obj.pos, cand.obj.vel, candGnd);
          // Outside its reach it can still be tracking a target that is coming in, so the reaction time is already running when it arrives.
          if (!wez.inWez && wez.closingMs <= 0) continue;

          // Respect channel limit if engaging a distinct new target
          if (!activeOnSite.has(cand.id) && activeOnSite.size >= spec.channels) continue;
          const inFlightOnThisTarget = this.missiles.filter((m) => !m.done && m.targetId === cand.id).length;
          if (inFlightOnThisTarget >= 2) continue; // never pile > 2 active hostile SAMs on one aircraft simultaneously

          // High-cover magnet: bright clear-sky fighters (e.g. Lightning F.6) draw SAM fire ahead of low clutter skimmers
          const candAgl = Math.max(0, cand.obj.pos.z - candGnd);
          const highCoverMagnet = candAgl > 1_200 ? 0.55 : (candAgl < 450 ? 1.45 : 1.0);
          const sticky = cand.id === st.lockedTargetId ? 0.72 : 1.0;
          const score = d * sticky * (wez.inRne ? 0.85 : 1.0) * highCoverMagnet * (wez.inWez ? 1 : 10);
          if (score < bestScore) {
            bestScore = score;
            chosen = { cand, wez, dist: d, inFlightCount: inFlightOnThisTarget, azRad: candAz };
          }
        }

        if (chosen) {
          if (st.lockedTargetId && st.lockedTargetId !== chosen.cand.id) {
            st.lockS = 0;
          }
          if (st.engagedTargetId && st.engagedTargetId !== chosen.cand.id && !activeOnSite.has(st.engagedTargetId)) {
            st.engagedTargetId = null;
            st.engagedHoldS = 0;
          }
          if (!hasCommittedSector) {
            st.dishAzRad = iadsCtx
              ? slewAzimuthRad(st.dishAzRad, chosen.azRad, dishSlewDegS * DEG * stepS)
              : chosen.azRad;
          }
          st.locking = chosen.wez.inWez || activeOnSite.has(chosen.cand.id);
          st.lockedTargetId = chosen.cand.id;

          const dishErrDeg = Math.abs(wrapAzRad(chosen.azRad - st.dishAzRad)) / DEG;
          const dishAligned = !iadsCtx || dishErrDeg <= sectorHalfDeg * 0.5;
          if (dishAligned) {
            st.lockS += stepS;
          }

          let coldAddS = 0;
          let ordSatAddS = 0;
          let iffAddS = 0;
          st.iffHesitating = false;
          if (iadsCtx) {
            const branch: SovietBranch = sovietBranchForGroundType(g.type.id);
            const nearCombatAlert = iadsCtx.alertPositions?.some((p) => Math.hypot(p.x - g.pos.x, p.y - g.pos.y) <= 18_000) ?? false;
            const siteAlerted = (st.alertUntilS ?? 0) > time || nearCombatAlert || iadsCtx.isSiteCued(g.uid, branch, g.pos);
            coldAddS = siteAlerted ? 0 : coldSurpriseS;
            if (iadsCtx.incomingOrdnancePositions?.some((p) => Math.hypot(p.x - g.pos.x, p.y - g.pos.y) <= 18_000)) {
              ordSatAddS = 3.0;
            }
            if (iadsCtx.redAircraftPositions) {
              for (const redPos of iadsCtx.redAircraftPositions) {
                if (length(sub(redPos, chosen.cand.obj.pos)) <= 6_000) {
                  const redAz = Math.atan2(redPos.x - origin.x, redPos.y - origin.y);
                  if (Math.abs(wrapAzRad(redAz - chosen.azRad)) / DEG <= 12) {
                    iffAddS = 3.0;
                    st.iffHesitating = true;
                    break;
                  }
                }
              }
            }
          }

          const cued = Boolean(iadsCtx?.isSiteCued(g.uid, sovietBranchForGroundType(g.type.id), g.pos));
          const needS = samNeedS(spec, st, chosen.cand.id, cued) + coldAddS + ordSatAddS + iffAddS;
          const effSalvo = this.reactionScale > 1.25 ? 1 : spec.salvoSize; // Cadet = single-shot, Normal+ = salvo doctrine
          if (
            dishAligned
            && chosen.wez.inWez
            && st.lockS >= needS
            && st.cooldownS <= 0
            && (st.salvoQueued ?? 0) === 0
            && chosen.inFlightCount < effSalvo
            && this.missiles.length < MAX_HOSTILE_AIRBORNE
          ) {
            st.lockS = 0;
            st.engagedTargetId = chosen.cand.id;
            st.engagedHoldS = 2.5;
            st.cooldownS = spec.reloadS * this.reactionScale;
            st.alertUntilS = time + 180;
            this.spawnHostileSam(time, g, spec, st, origin, chosen.cand.obj, player, rng, events);
            if (effSalvo > 1 && chosen.wez.inRne && st.ammoLeft > 0) {
              st.salvoQueued = 1;
              st.salvoTargetId = chosen.cand.id;
              st.salvoTimerS = spec.salvoSpacingS;
            }
          }
        } else {
          st.locking = false;
          st.iffHesitating = false;
          st.lockS = Math.max(0, st.lockS - stepS * 1.5);
          if (st.lockS === 0) {
            st.lockedTargetId = null;
            if (!st.engagedTargetId || (!activeOnSite.has(st.engagedTargetId) && (st.engagedHoldS ?? 0) <= 0)) {
              st.engagedTargetId = null;
            }
          }
        }
      }
    }

    // 2. Step in-flight hostile SAM missiles
    for (let i = this.missiles.length - 1; i >= 0; i--) {
      const m = this.missiles[i]!;
      const targetCand = candidateById.get(m.targetId);
      if (!targetCand) {
        m.done = true;
        events.push({ kind: 'samMiss', time, missileId: m.id, targetId: m.targetId, systemName: m.spec.name, pos: { ...m.st.pos }, reason: 'target destroyed' });
        this.missiles.splice(i, 1);
        continue;
      }
      const shooter = ground.find((g) => g.uid === m.shooterUid);
      const shooterSuppressed = this.isSuppressed(m.shooterUid, time);
      const shooterAlive = !!shooter && !shooter.destroyed && !shooter.burning && !shooter.withdrawing && !shooterSuppressed && !isSamScooting(shooter) && this.hasSupportingRadar(shooter, m.spec.requiresRadarType, ground);

      const res = this.stepOneSamMissile({
        m,
        dt,
        time,
        shooter,
        shooterAlive,
        radarOrigin: shooter ? this.radarOriginOf(shooter, m.spec, ground) : undefined,
        targetObj: targetCand.obj,
        targetDamageSpec: targetCand.damageSpec ?? null,
        decoys,
        env,
        groundAt,
        rng,
      });

      if (res.outcome === 'hit') {
        m.done = true;
        events.push({
          kind: 'samHit',
          time,
          missileId: m.id,
          targetId: m.targetId,
          systemName: m.spec.name,
          pos: res.cpaPos,
          vel: { ...m.st.vel },
          damage: m.spec.warheadDamage,
          rel: res.rel,
          warhead: m.spec.warhead,
          contactFuzed: m.spec.contactFuzed,
        });
        this.missiles.splice(i, 1);
      } else if (res.outcome === 'miss') {
        m.done = true;
        events.push({
          kind: 'samMiss',
          time,
          missileId: m.id,
          targetId: m.targetId,
          systemName: m.spec.name,
          pos: res.cpaPos,
          reason: res.reason,
          defect: res.defect,
        });
        this.missiles.splice(i, 1);
      }
    }

    return events;
  }

  /**
   * Step live NATO Western airfield SAM batteries (MIM-23B I-HAWK & BAe Rapier) defending BIKF/BIRK/BIIS/BIAR
   * against intruding Soviet aircraft when hostilities are open. Strictly never fires on NATO aircraft.
   */
  stepFriendlySams(
    dt: number,
    time: number,
    redTargets: ReadonlyArray<{ id: string; obj: SensedObject; damageSpec?: DamageSpec | null }>,
    ground: ReadonlyArray<GroundTarget>,
    env: SensorEnvironment,
    groundAt: (x: number, y: number) => number,
    rng: Rng,
    decoys?: ReadonlyArray<Decoy>,
    natoIadsCtx?: NatoSamIadsContext,
  ): FriendlySamEvent[] {
    const events: FriendlySamEvent[] = [];
    if (!this.enabled || this.holdFire) return events;

    const byId = new Map(redTargets.map((t) => [t.id, t]));

    // 1. Scan & launch from live NATO MIM-23 I-HAWK / Rapier sites at 2 Hz
    this.friendlyScanAccumS += dt;
    if (this.friendlyScanAccumS >= 0.5 && redTargets.length > 0) {
      const stepS = this.friendlyScanAccumS;
      this.friendlyScanAccumS = 0;
      for (const g of ground) {
        if (g.destroyed || g.burning || g.withdrawing || g.type.faction !== 'nato') continue;
        const spec = NATO_SAM_CATALOG[g.type.id];
        if (!spec) continue;
        let st = this.friendlySites.get(g.uid);
        if (!st) {
          st = {
            uid: g.uid,
            spec,
            ammoLeft: spec.ammo,
            lockS: 0,
            cooldownS: 2,
            locking: false,
            lockedTargetId: null,
            salvoQueued: 0,
            salvoTargetId: null,
            salvoTimerS: 0,
            dishAzRad: g.headingRad,
          };
          this.friendlySites.set(g.uid, st);
        }
        st.dishAzRad ??= g.headingRad;
        if (st.cooldownS > 0) st.cooldownS = Math.max(0, st.cooldownS - stepS);
        if (st.salvoTimerS && st.salvoTimerS > 0) st.salvoTimerS = Math.max(0, st.salvoTimerS - stepS);
        if (st.ammoLeft <= 0 || !this.hasSupportingRadar(g, spec.requiresRadarType, ground)) {
          st.lockS = 0;
          st.locking = false;
          st.lockedTargetId = null;
          st.salvoQueued = 0;
          st.iffHesitating = false;
          continue;
        }
        const origin = samOriginOf(g);
        const radarOrigin = this.radarOriginOf(g, spec, ground);

        // Salvo follow-up launch
        if ((st.salvoQueued ?? 0) > 0 && (st.salvoTimerS ?? 0) <= 0 && st.salvoTargetId) {
          const salvoRt = byId.get(st.salvoTargetId);
          if (salvoRt && this.friendlyMissiles.length < MAX_FRIENDLY_AIRBORNE && st.ammoLeft > 0) {
            const salvoGnd = env.los
              ? Math.max(env.los.heightAt(salvoRt.obj.pos.x, salvoRt.obj.pos.y), 0)
              : Math.max(groundAt(salvoRt.obj.pos.x, salvoRt.obj.pos.y), 0);
            const wez = evaluateSamWez(spec, origin, salvoRt.obj.pos, salvoRt.obj.vel, salvoGnd);
            const det = observeSamAcquisition(spec, radarOrigin, salvoRt.obj, env, decoys ?? []);
            if (det.blocked === null && det.snr >= spec.radar.loseSnr && wez.inWez) {
              st.ammoLeft--;
              st.alertUntilS = time + 180;
              const relTgt = sub(salvoRt.obj.pos, origin);
              const toTgt = normalize(relTgt);
              let launchDir: Vec3;
              if (spec.guidanceMode === 'command-eo') {
                const horiz = Math.hypot(relTgt.x, relTgt.y);
                const elev = Math.atan2(relTgt.z, Math.max(horiz, 1));
                const pitch = clamp(Math.max(elev + 4 * DEG, 10 * DEG), 10 * DEG, 80 * DEG);
                const hUx = horiz > 1e-3 ? relTgt.x / horiz : 1;
                const hUy = horiz > 1e-3 ? relTgt.y / horiz : 0;
                launchDir = { x: hUx * Math.cos(pitch), y: hUy * Math.cos(pitch), z: Math.sin(pitch) };
              } else {
                launchDir = normalize(add(scale(toTgt, 0.72), { x: 0, y: 0, z: 0.69 }));
              }
              const launchPos: Vec3 = { x: origin.x, y: origin.y, z: origin.z + 5 };
              const id = `nato-sam:${this.nextId++}`;
              const defect = this.rollDefect(spec, rng);
              this.friendlyMissiles.push({
                id,
                team: 'blue',
                targetId: salvoRt.id,
                shooterUid: g.uid,
                spec,
                st: newMissileFlight(spec.flight, launchPos, scale(launchDir, 90)),
                prevPos: { ...launchPos },
                guideU: toTgt,
                guideUTruth: toTgt,
                guideOmega: { x: 0, y: 0, z: 0 },
                guideNoise: { x: 0, y: 0, z: 0 },
                defectKind: defect.kind,
                defectAtS: defect.atS,
                defectTriggered: false,
                defectTurnAxis: defect.turnAxis,
                done: false,
                lostTrackS: 0,
              });
              events.push({ kind: 'natoSamLaunch', time, missileId: id, shooterUid: g.uid, systemName: spec.name, targetId: salvoRt.id, pos: launchPos });
            }
          }
          st.salvoQueued = 0;
          st.salvoTargetId = null;
        }

        // Track active engagement dish azimuth & sector lockout
        const sectorHalfDeg = spec.sectorHalfDeg ?? 40;
        const dishSlewDegS = spec.dishSlewDegS ?? 35;
        const coldSurpriseS = spec.coldSurpriseS ?? 2.5;
        const activeOnSite = new Set(this.friendlyMissiles.filter((m) => !m.done && m.shooterUid === g.uid).map((m) => m.targetId));
        if ((st.engagedHoldS ?? 0) > 0) st.engagedHoldS = Math.max(0, (st.engagedHoldS ?? 0) - stepS);
        const committedTargetId = activeOnSite.values().next().value ?? (st.locking ? st.lockedTargetId : null) ?? null;
        const committedRt = committedTargetId ? byId.get(committedTargetId) : undefined;
        const hasCommittedSector = Boolean(committedRt && (activeOnSite.size > 0 || st.locking));
        if (committedRt && hasCommittedSector) {
          const engagedAz = Math.atan2(committedRt.obj.pos.x - origin.x, committedRt.obj.pos.y - origin.y);
          st.dishAzRad = slewAzimuthRad(st.dishAzRad, engagedAz, dishSlewDegS * DEG * stepS);
        }
        st.sectorLockedOutIds = new Set<string>();

        let bestTgt: { id: string; obj: SensedObject; dist: number; wez: SamWezResult; azRad: number } | null = null;
        let bestScore = Infinity;
        for (const rt of redTargets) {
          const d = length(sub(rt.obj.pos, origin));
          if (d < spec.minRangeM || d > spec.maxRangeM * SAM_TRACK_RANGE_FACTOR || rt.obj.pos.z > spec.maxAltM) continue;
          const candAz = Math.atan2(rt.obj.pos.x - origin.x, rt.obj.pos.y - origin.y);
          if (hasCommittedSector && rt.id !== committedTargetId) {
            const offSectorDeg = Math.abs(wrapAzRad(candAz - st.dishAzRad)) / DEG;
            if (offSectorDeg > sectorHalfDeg) {
              st.sectorLockedOutIds.add(rt.id);
              continue;
            }
          }
          const det = observeSamAcquisition(spec, radarOrigin, rt.obj, env, decoys ?? []);
          if (det.blocked !== null || det.snr < spec.radar.acquireSnr) continue;
          const candGnd = env.los
            ? Math.max(env.los.heightAt(rt.obj.pos.x, rt.obj.pos.y), 0)
            : Math.max(groundAt(rt.obj.pos.x, rt.obj.pos.y), 0);
          const wez = evaluateSamWez(spec, origin, rt.obj.pos, rt.obj.vel, candGnd);
          if (!wez.inWez && wez.closingMs <= 0) continue;

          if (!activeOnSite.has(rt.id) && activeOnSite.size >= spec.channels) continue;
          const inFlightOnThisTarget = this.friendlyMissiles.filter((m) => !m.done && m.targetId === rt.id).length;
          if (inFlightOnThisTarget >= 2) continue;

          // Milder NATO high-cover magnet (0.70x >1,200 m AGL vs 1.25x <450 m AGL)
          const candAgl = Math.max(0, rt.obj.pos.z - candGnd);
          const highCoverMagnet = candAgl > 1_200 ? 0.70 : (candAgl < 450 ? 1.25 : 1.0);
          const sticky = rt.id === st.lockedTargetId ? 0.72 : 1.0;
          const score = d * sticky * (wez.inRne ? 0.85 : 1.0) * highCoverMagnet * (wez.inWez ? 1 : 10);
          if (score < bestScore) {
            bestScore = score;
            bestTgt = { id: rt.id, obj: rt.obj, dist: d, wez, azRad: candAz };
          }
        }
        if (bestTgt) {
          if (st.lockedTargetId && st.lockedTargetId !== bestTgt.id) {
            st.lockS = 0;
          }
          if (st.engagedTargetId && st.engagedTargetId !== bestTgt.id && !activeOnSite.has(st.engagedTargetId)) {
            st.engagedTargetId = null;
            st.engagedHoldS = 0;
          }
          if (!hasCommittedSector) {
            st.dishAzRad = natoIadsCtx
              ? slewAzimuthRad(st.dishAzRad, bestTgt.azRad, dishSlewDegS * DEG * stepS)
              : bestTgt.azRad;
          }
          st.locking = bestTgt.wez.inWez || activeOnSite.has(bestTgt.id);
          st.lockedTargetId = bestTgt.id;

          const dishErrDeg = Math.abs(wrapAzRad(bestTgt.azRad - st.dishAzRad)) / DEG;
          const dishAligned = !natoIadsCtx || dishErrDeg <= sectorHalfDeg * 0.5;
          if (dishAligned) {
            st.lockS += stepS;
          }

          if (natoIadsCtx?.onOpticalSpot && g.type.id === 'rapier-launcher') {
            natoIadsCtx.onOpticalSpot({
              sourceUid: g.uid,
              sourceName: g.type.name,
              sourceTypeId: g.type.id,
              sourcePos: { ...g.pos },
              targetId: bestTgt.id,
              targetPos: { ...bestTgt.obj.pos },
              targetVel: { ...bestTgt.obj.vel },
              radarGuided: false,
            });
          }

          let coldAddS = 0;
          let ordSatAddS = 0;
          let iffAddS = 0;
          st.iffHesitating = false;
          if (natoIadsCtx) {
            const nearCombatAlert = natoIadsCtx.alertPositions?.some((p) => Math.hypot(p.x - g.pos.x, p.y - g.pos.y) <= 18_000) ?? false;
            const siteAlerted = (st.alertUntilS ?? 0) > time || nearCombatAlert || natoIadsCtx.isSiteCued(g.uid, g.pos);
            coldAddS = siteAlerted ? 0 : coldSurpriseS;
            if (natoIadsCtx.incomingOrdnancePositions?.some((p) => Math.hypot(p.x - g.pos.x, p.y - g.pos.y) <= 15_000)) {
              ordSatAddS = 2.0;
            }
            if (natoIadsCtx.blueAircraftPositions) {
              for (const bluePos of natoIadsCtx.blueAircraftPositions) {
                const blueDist = length(sub(bluePos, origin));
                if (blueDist <= bestTgt.dist * 1.25) {
                  const blueAz = Math.atan2(bluePos.x - origin.x, bluePos.y - origin.y);
                  if (Math.abs(wrapAzRad(blueAz - bestTgt.azRad)) / DEG <= 15) {
                    iffAddS = 1.5;
                    st.iffHesitating = true;
                    break;
                  }
                }
              }
            }
          }

          const needS = samNeedS(spec, st, bestTgt.id, Boolean(natoIadsCtx?.isSiteCued(g.uid, g.pos))) + coldAddS + ordSatAddS + iffAddS;
          if (dishAligned && bestTgt.wez.inWez && st.lockS >= needS && st.cooldownS <= 0 && this.friendlyMissiles.length < MAX_FRIENDLY_AIRBORNE) {
            st.ammoLeft--;
            st.lockS = 0;
            st.engagedTargetId = bestTgt.id;
            st.engagedHoldS = 2.5;
            st.cooldownS = spec.reloadS;
            st.alertUntilS = time + 180;
            const relTgt = sub(bestTgt.obj.pos, origin);
            const toTgt = normalize(relTgt);
            let launchDir: Vec3;
            if (spec.guidanceMode === 'command-eo') {
              const horiz = Math.hypot(relTgt.x, relTgt.y);
              const elev = Math.atan2(relTgt.z, Math.max(horiz, 1));
              const pitch = clamp(Math.max(elev + 4 * DEG, 10 * DEG), 10 * DEG, 80 * DEG);
              const hUx = horiz > 1e-3 ? relTgt.x / horiz : 1;
              const hUy = horiz > 1e-3 ? relTgt.y / horiz : 0;
              launchDir = { x: hUx * Math.cos(pitch), y: hUy * Math.cos(pitch), z: Math.sin(pitch) };
            } else {
              launchDir = normalize(add(scale(toTgt, 0.72), { x: 0, y: 0, z: 0.69 }));
            }
            const launchVel = scale(launchDir, 90);
            const launchPos: Vec3 = { x: origin.x, y: origin.y, z: origin.z + 5 };
            const id = `nato-sam:${this.nextId++}`;
            const defect = this.rollDefect(spec, rng);
            this.friendlyMissiles.push({
              id,
              team: 'blue',
              targetId: bestTgt.id,
              shooterUid: g.uid,
              spec,
              st: newMissileFlight(spec.flight, launchPos, launchVel),
              prevPos: { ...launchPos },
              guideU: toTgt,
              guideUTruth: toTgt,
              guideOmega: { x: 0, y: 0, z: 0 },
              guideNoise: { x: 0, y: 0, z: 0 },
              defectKind: defect.kind,
              defectAtS: defect.atS,
              defectTriggered: false,
              defectTurnAxis: defect.turnAxis,
              done: false,
              lostTrackS: 0,
            });
            events.push({ kind: 'natoSamLaunch', time, missileId: id, shooterUid: g.uid, systemName: spec.name, targetId: bestTgt.id, pos: launchPos });
            if (spec.salvoSize > 1 && bestTgt.wez.inRne && st.ammoLeft > 0) {
              st.salvoQueued = 1;
              st.salvoTargetId = bestTgt.id;
              st.salvoTimerS = spec.salvoSpacingS;
            }
          }
        } else {
          st.locking = false;
          st.iffHesitating = false;
          st.lockS = Math.max(0, st.lockS - stepS * 1.5);
          if (st.lockS === 0) {
            st.lockedTargetId = null;
            if (!st.engagedTargetId || (!activeOnSite.has(st.engagedTargetId) && (st.engagedHoldS ?? 0) <= 0)) {
              st.engagedTargetId = null;
            }
          }
        }
      }
    }

    // 2. Step in-flight NATO SAM missiles toward their locked Soviet aircraft
    for (let i = this.friendlyMissiles.length - 1; i >= 0; i--) {
      const m = this.friendlyMissiles[i]!;
      const tgt = byId.get(m.targetId);
      if (!tgt) {
        m.done = true;
        this.friendlyMissiles.splice(i, 1);
        continue;
      }
      const shooter = ground.find((g) => g.uid === m.shooterUid);
      const shooterAlive = !!shooter && !shooter.destroyed && !shooter.burning && !shooter.withdrawing && this.hasSupportingRadar(shooter, m.spec.requiresRadarType, ground);
      const res = this.stepOneSamMissile({
        m,
        dt,
        time,
        shooter,
        shooterAlive,
        radarOrigin: shooter ? this.radarOriginOf(shooter, m.spec, ground) : undefined,
        targetObj: tgt.obj,
        targetDamageSpec: tgt.damageSpec ?? null,
        decoys: decoys ?? [],
        env,
        groundAt,
        rng,
      });

      if (res.outcome === 'hit') {
        m.done = true;
        events.push({
          kind: 'natoSamHit',
          time,
          missileId: m.id,
          systemName: m.spec.name,
          targetId: m.targetId,
          pos: res.cpaPos,
          vel: { ...m.st.vel },
          damage: m.spec.warheadDamage,
          rel: res.rel,
          warhead: m.spec.warhead,
          contactFuzed: m.spec.contactFuzed,
        });
        this.friendlyMissiles.splice(i, 1);
      } else if (res.outcome === 'miss') {
        m.done = true;
        this.friendlyMissiles.splice(i, 1);
      }
    }
    return events;
  }

  /** Shared pure guidance, cold-launch VLS, lofting, ECCM, defect, and airframe-box/CPA fuzing step. */
  private stepOneSamMissile(opts: {
    m: HostileSamMissile;
    dt: number;
    time: number;
    shooter: GroundTarget | undefined;
    shooterAlive: boolean;
    radarOrigin?: Vec3;
    targetObj: SensedObject;
    targetDamageSpec: DamageSpec | null;
    decoys: ReadonlyArray<Decoy>;
    env: SensorEnvironment;
    groundAt: (x: number, y: number) => number;
    rng: Rng;
    friendlyProxMarginM?: number;
  }): { outcome: 'flying' } | { outcome: 'hit'; cpaPos: Vec3; rel: Vec3 } | { outcome: 'miss'; cpaPos: Vec3; reason: string; defect?: SamDefectKind } {
    const { m, dt, time, shooter, shooterAlive, radarOrigin, targetObj, targetDamageSpec, decoys, env, groundAt, rng, friendlyProxMarginM = 0 } = opts;
    m.prevPos = { ...m.st.pos };

    // Phase A: Vertical VLS cold-launch ejection before booster ignites
    if (m.coldLaunchS && m.coldLaunchS > 0) {
      m.coldLaunchS = Math.max(0, m.coldLaunchS - dt);
      m.st.vel.z -= G0 * dt;
      m.st.pos = add(m.st.pos, scale(m.st.vel, dt));
      m.st.motorOn = false;
      m.st.speedMs = length(m.st.vel);
      if (m.coldLaunchS <= 0) {
        if (m.defectKind === 'ignition') {
          m.defectTriggered = true;
          return { outcome: 'miss', cpaPos: { ...m.st.pos }, reason: 'booster ignition failure', defect: 'ignition' };
        }
        m.st.motorOn = true;
        m.st.t = 0; // Full booster burn begins cleanly after VLS tube clearance
      }
      return { outcome: 'flying' };
    }

    // Phase B: Rail ignition failure defect shortly after launch
    if (m.defectKind === 'ignition' && !m.defectTriggered && m.st.t >= (m.defectAtS ?? 0.6)) {
      m.defectTriggered = true;
      return { outcome: 'miss', cpaPos: { ...m.st.pos }, reason: 'motor ignition failure', defect: 'ignition' };
    }

    // Evaluate radar/EO or passive IR seeker tracking state
    let guided = false;
    let eoTracked = false;
    let aimPos = targetObj.pos;
    let aimVel = targetObj.vel;
    let jitterDeg = m.spec.radar.noiseDeg;

    if (m.spec.guidanceMode === 'ir') {
      const det = observeHeat(m.spec.radar, m.st.pos, targetObj, env);
      const gimbalCos = Math.cos((m.spec.radar.gimbalDeg ?? 75) * DEG);
      const inGimbal = m.st.t <= 0.5 || dot(normalize(m.st.vel), det.obs.dir) >= gimbalCos;
      const dayF = daylightVisualFactor(env.sunDir.z, (targetObj.engine?.reheat ?? 0) > 0.15);
      const visT = transmission(env.air, m.st.pos, targetObj.pos, 'visible').t;
      const losOk = !env.los || lineOfSight(env.los, m.st.pos, targetObj.pos, { k: K_OPTICAL }).clear;
      const photoLock = dayF >= 0.5 && losOk && visT >= 0.35 && det.obs.rangeM <= 3_800;

      if (inGimbal && ((det.obs.blocked === null && det.obs.snr >= m.spec.radar.loseSnr) || photoLock)) {
        guided = true;
        m.lostTrackS = 0;
        const targetIrSnr = Math.max(det.obs.snr, photoLock ? 1.15 : 0);
        if (m.decoyedFlareId && (m.decoyedUntilS ?? 0) > time) {
          const seduced = decoys.find((d) => d.id === m.decoyedFlareId && d.kind === 'flare');
          if (seduced) {
            aimPos = seduced.pos;
            aimVel = seduced.vel;
          } else {
            m.decoyedFlareId = null;
          }
        } else if (decoys.length > 0 && det.obs.rangeM <= 5_500) {
          m.decoyedFlareId = null;
          const irReject = effectiveIrDecoyRejection(m.spec.radar, det.obs);
          const coneCos = Math.cos(14 * DEG);
          for (const d of decoys) {
            if (d.kind !== 'flare') continue;
            const flareObs = observeFlare(m.spec.radar, m.st.pos, d, env);
            if (flareObs.blocked !== null || flareObs.snr <= 0) continue;
            if (dot(det.obs.dir, flareObs.dir) < coneCos) continue;
            if (flareObs.snr / Math.max(0.5, irReject) >= targetIrSnr * 0.55) {
              // The seeker's daylight photo-contrast channel is what sees past a flare, so at night this chance is halved.
              m.flareProof ??= rng.chance((m.spec.flareProofChance ?? 0) * (dayF >= 0.5 ? 1 : 0.5));
              if (m.flareProof) break;
              m.decoyedFlareId = d.id;
              m.decoyedUntilS = time + 2.0;
              aimPos = d.pos;
              aimVel = d.vel;
              break;
            }
          }
        }
      } else {
        m.lostTrackS += dt;
      }
    } else if (shooterAlive && shooter) {
      const origin = radarOrigin ?? samOriginOf(shooter);
      const det = observeRadar(m.spec.radar, origin, { x: 0, y: 0, z: 0 }, targetObj, env, true);

      // SHORAD ('command-eo') backup: clear-weather daylight optical tracking bypasses radar notch/multipath
      const eoMaxM = 8_000 * daylightVisualFactor(env.sunDir.z, (targetObj.engine?.reheat ?? 0) > 0.15);
      if (m.spec.guidanceMode === 'command-eo' && eoMaxM >= 500 && length(sub(targetObj.pos, origin)) <= eoMaxM) {
        const losOk = !env.los || lineOfSight(env.los, origin, targetObj.pos, { k: K_OPTICAL }).clear;
        const visT = transmission(env.air, origin, targetObj.pos, 'visible').t;
        if (losOk && visT >= 0.35) eoTracked = true;
      }

      // SARH & TVM SAM missile seekers need clear LOS to target; TVM & Command SAMs also need guidance uplink LOS from launcher
      const seekerLosOk = (m.spec.guidanceMode !== 'sarh' && m.spec.guidanceMode !== 'tvm') || !env.los
        || lineOfSight(env.los, m.st.pos, targetObj.pos, { k: K_RADAR }).clear;
      const uplinkRequired = m.st.t >= 0.8 && (m.spec.guidanceMode === 'tvm' || m.spec.guidanceMode === 'command' || m.spec.guidanceMode === 'command-eo');
      const uplinkLosOk = !uplinkRequired || !env.los
        || lineOfSight(env.los, origin, m.st.pos, { k: eoTracked ? K_OPTICAL : K_RADAR }).clear;

      const corridor = !eoTracked && decoys.length > 0
        ? chaffCorridorAttenuation(origin, targetObj.pos, decoys, m.spec.radar.radar?.jamFactor ?? 0.85)
        : { snrScale: 1, jitterDeg: 0 };
      if (corridor.snrScale < 1) det.obs.snr *= corridor.snrScale;

      if (((det.obs.blocked === null && det.obs.snr >= m.spec.radar.loseSnr && seekerLosOk) || eoTracked) && uplinkLosOk) {
        guided = true;
        m.lostTrackS = 0;
        const multipathRaw = eoTracked ? 0 : (det.obs.multipathDeg ?? 0);
        const jamDb = jammingLossDb(targetObj.ecmDb, targetObj.pos, targetObj.vel, origin, m.spec.radar.radar?.jamFactor);
        const jamJitterDeg = !eoTracked && jamDb > 0.5
          ? Math.min(0.68, (jamDb / 9) * (1.25 - m.spec.eccmLevel * 0.85) * 0.95)
          : 0;
        jitterDeg = Math.hypot(m.spec.radar.noiseDeg, multipathRaw, jamJitterDeg, corridor.jitterDeg);

        const optical = eoTracked ? m.spec.opticalBackup : undefined;
        if (optical) {
          // The operator's hand follows the target's movement all the time, a little late.
          const a = Math.min(1, dt / optical.lagS);
          const slow = m.opticalVel ?? targetObj.vel;
          m.opticalVel = add(scale(slow, 1 - a), scale(targetObj.vel, a));
          const radarSpoilt = det.obs.blocked !== null || jamDb >= JAM_SPOILS_DB
            || decoys.some((d) => d.kind === 'chaff' && d.ageS >= 0.15 && d.ageS < 6.5 && length(sub(d.pos, targetObj.pos)) < 750);
          if (radarSpoilt) {
            m.opticalErr ??= { across: gauss(rng), up: gauss(rng) };
            const sight = sub(targetObj.pos, origin);
            const errM = length(sight) * optical.errorMrad * 1e-3;
            const across = normalize({ x: sight.y, y: -sight.x, z: 0 });
            aimPos = add(
              add(targetObj.pos, scale(sub(m.opticalVel, targetObj.vel), optical.lagS)),
              { x: across.x * m.opticalErr.across * errM, y: across.y * m.opticalErr.across * errM, z: m.opticalErr.up * errM },
            );
          }
        }

        // Chaff seduction scaled by system ECCM level + optical EO immunity + beaming + ECM
        if (!eoTracked && m.decoyedChaffId && (m.decoyedUntilS ?? 0) > time) {
          const seduced = decoys.find((d) => d.id === m.decoyedChaffId && d.kind === 'chaff');
          if (seduced) {
            aimPos = seduced.pos;
            aimVel = seduced.vel;
          } else {
            m.decoyedChaffId = null;
          }
        } else {
          m.decoyedChaffId = null;
          const dToMsl = length(sub(m.st.pos, targetObj.pos));
          if (!eoTracked && decoys.length > 0 && dToMsl <= 14_000) {
            const nearChaff = decoys.find((d) => d.kind === 'chaff' && d.ageS >= 0.15 && d.ageS < 6.5 && length(sub(d.pos, targetObj.pos)) < 750);
            if (nearChaff) {
              const toOrigin = normalize(sub(origin, targetObj.pos));
              const pSpeed = Math.max(1, length(targetObj.vel));
              const radialFrac = Math.abs(dot(targetObj.vel, toOrigin)) / pSpeed;
              const tgtAgl = Math.max(0, targetObj.pos.z - Math.max(groundAt(targetObj.pos.x, targetObj.pos.y), 0));
              const beamBonus = radialFrac < 0.35 ? 2.2 : radialFrac < 0.65 ? 1.35 : steadyChaff(tgtAgl);
              const ecmBonus = 1 + 0.85 * clamp(jamDb / JAM_FULL_CHAFF_DB, 0, 1);
              const eccmReject = 1 - clamp(m.spec.eccmLevel, 0.2, 0.85) * 0.50;
              const ratePerS = 0.58 * beamBonus * ecmBonus * eccmReject;
              if (rng.chance(1 - Math.exp(-ratePerS * dt))) {
                m.decoyedChaffId = nearChaff.id;
                m.decoyedUntilS = time + 2.4;
                aimPos = nearChaff.pos;
                aimVel = nearChaff.vel;
              }
            }
          }
        }

        // Low over the water the radar also sees the target mirrored in the surface, and some rounds steer for the mirror image.
        const overSea = groundAt(targetObj.pos.x, targetObj.pos.y) <= 1;
        if (m.spec.seaImageChance && overSea && !eoTracked && !m.decoyedChaffId && length(sub(m.st.pos, targetObj.pos)) < 3_500) {
          m.seaImage ??= rng.chance(m.spec.seaImageChance * clamp((180 - targetObj.pos.z) / 120, 0, 1));
          if (m.seaImage && targetObj.pos.z < 180) aimPos = { ...aimPos, z: -aimPos.z };
        }
      } else {
        m.lostTrackS += dt;
      }
    } else {
      m.lostTrackS += dt;
    }

    // Phase C: Guidance malfunction defect (hard-over control fin lock or dead seeker)
    if (m.defectKind === 'guidance' && m.st.t >= (m.defectAtS ?? 3.5)) {
      m.defectTriggered = true;
      guided = false;
      m.lostTrackS = Math.max(m.lostTrackS, m.spec.radar.memoryS * 0.7);
    }

    // Compute noisy-LOS PN/APN + midcourse lofting command
    let cmd: Vec3;
    const minSteerS = m.spec.verticalLaunch ? 0.25 : m.spec.guidanceMode === 'ir' ? 0.18 : m.spec.guidanceMode === 'command-eo' ? 0.25 : 0.4;
    if (m.defectKind === 'guidance' && m.defectTriggered && m.defectTurnAxis) {
      cmd = scale(m.defectTurnAxis, Math.min(14, m.spec.flight.maxG) * G0);
    } else if (guided && m.st.t > minSteerS) {
      const to = sub(aimPos, m.st.pos);
      const R = Math.max(length(to), 1);
      const uTruth = scale(to, 1 / R);

      if (m.spec.flight.apn && !m.decoyedChaffId && !m.decoyedFlareId) {
        if (m.prevTgtVel && dt > 1e-6) {
          const rawA = scale(sub(aimVel, m.prevTgtVel), 1 / dt);
          const rawMag = length(rawA);
          const maxA = 9 * G0;
          const clampedA = rawMag > maxA && rawMag > 1e-9 ? scale(rawA, maxA / rawMag) : rawA;
          const aK = 1 - Math.exp(-dt / 0.15);
          m.tgtAccel = add(scale(m.tgtAccel ?? { x: 0, y: 0, z: 0 }, 1 - aK), scale(clampedA, aK));
        }
        m.prevTgtVel = { ...aimVel };
      } else {
        m.prevTgtVel = null;
        m.tgtAccel = { x: 0, y: 0, z: 0 };
      }

      // Band-limited Ornstein-Uhlenbeck radar/multipath/ECM aim jitter; differentiated into LOS rate!
      const jitterRad = jitterDeg * DEG;
      const na = 1 - Math.exp(-dt / NOISE_TAU_S);
      const noiseStd = jitterRad * Math.sqrt(Math.max(0, 1 - (1 - na) * (1 - na)));
      const prevNoise = m.guideNoise ?? { x: 0, y: 0, z: 0 };
      const nextNoise = {
        x: prevNoise.x * (1 - na) + gauss(rng) * noiseStd,
        y: prevNoise.y * (1 - na) + gauss(rng) * noiseStd,
        z: prevNoise.z * (1 - na) + gauss(rng) * noiseStd,
      };
      // Below multipathAltM, radar surface image pulls guidance bias slightly downward
      const aimAgl = Math.max(0, aimPos.z - Math.max(groundAt(aimPos.x, aimPos.y), 0));
      const mpBiasZ = (!eoTracked && m.spec.radar.radar?.multipathAltM && aimAgl < m.spec.radar.radar.multipathAltM && !m.decoyedChaffId)
        ? -jitterRad * 0.45
        : 0;
      m.guideNoise = nextNoise;

      const uMeas = normalize({ x: uTruth.x + nextNoise.x, y: uTruth.y + nextNoise.y, z: uTruth.z + nextNoise.z + mpBiasZ });
      if (m.guideUMeas) {
        const rawOmega = scale(cross(m.guideUMeas, uMeas), 1 / Math.max(dt, 1e-6));
        const maxRate = Math.min(1.8, Math.max(0.15, (m.spec.radar.trackRateDegS || 30) * DEG));
        const rawMag = length(rawOmega);
        const clampedOmega = rawMag > maxRate && rawMag > 1e-9 ? scale(rawOmega, maxRate / rawMag) : rawOmega;
        const guideTauS = Math.max(0.10, (m.spec.flight.tauS ?? 0.35) * 0.45);
        const a = 1 - Math.exp(-dt / guideTauS);
        m.guideOmega = add(scale(m.guideOmega, 1 - a), scale(clampedOmega, a));
      } else {
        m.guideOmega = scale(m.guideOmega, 0.5);
      }
      m.guideUMeas = uMeas;
      m.guideUTruth = uTruth;
      m.guideU = uMeas;

      const closingMs = Math.max(140, -dot(sub(aimVel, m.st.vel), uTruth));
      cmd = pnCommand(m.spec.flight.navGain, uMeas, m.guideOmega, closingMs, m.st.vel, {
        targetAccel: m.tgtAccel,
        apnGain: m.spec.flight.apn ? 0.65 : 0,
      });

      // Energy-conserving midcourse lofting above thin-air climb arc, tapering smoothly into terminal dive
      const loft = m.spec.loft;
      if (loft && !(m.spec.verticalLaunch && !m.turnedOver) && R > loft.diveRangeM && m.st.t > 1.0 && m.st.pos.z < m.spec.maxAltM * 0.88 && aimPos.z < m.st.pos.z + 5_000) {
        const horizR = Math.max(1, Math.hypot(to.x, to.y));
        const pitchCur = Math.atan2(m.st.vel.z, Math.max(1, Math.hypot(m.st.vel.x, m.st.vel.y)));
        const loftBlend = clamp((R - loft.diveRangeM) / Math.max(4_000, loft.minRangeM - loft.diveRangeM + 4_000), 0, 1);
        const targetLoftRad = (loft.apexAngleDeg * DEG) * loftBlend;
        if (horizR > loft.diveRangeM && pitchCur < targetLoftRad) {
          const liftBias = clamp((targetLoftRad - pitchCur) * 2.8, 0, 1.0) * 5.5 * G0 * loftBlend;
          cmd = add(cmd, { x: 0, y: 0, z: liftBias });
        }
      }
    } else if (!guided && m.lostTrackS <= m.spec.radar.memoryS && m.st.t > minSteerS && m.guideUTruth) {
      // Coast on inertial memory along last smoothed LOS rate
      m.guideUMeas = undefined;
      m.prevTgtVel = null;
      m.tgtAccel = { x: 0, y: 0, z: 0 };
      const closingCoast = Math.max(180, length(m.st.vel));
      cmd = pnCommand(m.spec.flight.navGain * 0.65, m.guideUTruth, scale(m.guideOmega, 0.7), closingCoast, m.st.vel);
    } else {
      m.guideUMeas = undefined;
      m.prevTgtVel = null;
      m.tgtAccel = { x: 0, y: 0, z: 0 };
      cmd = pnCommand(0, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, 0, m.st.vel);
    }

    const wind = env.windAt ? env.windAt(m.st.pos, time) : { x: 0, y: 0, z: 0 };
    stepMissileFlight(m.spec.flight, m.st, cmd, wind, dt, this.deltaT);

    // A vertical launch is tipped over by its gas-jet vanes towards the target (plus the loft angle) straight after the motor lights; the
    // fins alone cannot do it, and without this the missile climbs straight up and never comes back. Turn rate estimated.
    if (m.spec.verticalLaunch && !m.turnedOver && !(m.defectKind === 'guidance' && m.defectTriggered)) {
      const to = sub(aimPos, m.st.pos);
      const horiz = Math.hypot(to.x, to.y);
      if (m.st.t >= VLS_TIP_START_S && horiz > 1) {
        const elev = Math.atan2(to.z, horiz);
        const loftBlend = m.spec.loft && horiz > m.spec.loft.diveRangeM
          ? clamp((horiz - m.spec.loft.diveRangeM) / Math.max(8_000, m.spec.loft.minRangeM - m.spec.loft.diveRangeM + 10_000), 0, 1)
          : 0;
        const loftRad = m.spec.loft ? (m.spec.loft.apexAngleDeg * DEG) * loftBlend : 0;
        const pitch = clamp(Math.max(elev + 2 * DEG, loftRad), -15 * DEG, 80 * DEG);
        const want = { x: (to.x / horiz) * Math.cos(pitch), y: (to.y / horiz) * Math.cos(pitch), z: Math.sin(pitch) };
        const speed = Math.max(1, length(m.st.vel));
        const dir = scale(m.st.vel, 1 / speed);
        const angle = Math.acos(clamp(dot(dir, want), -1, 1));
        const step = VLS_TIP_RATE_DEG_S * DEG * dt;
        const turned = angle <= step ? want : normalize(add(scale(dir, 1 - step / angle), scale(want, step / angle)));
        m.st.vel = scale(turned, speed);
        if (angle <= step) {
          m.turnedOver = true;
          m.turnoverEndS = m.st.t;
          m.guideUTruth = undefined;
          m.guideUMeas = undefined;
          m.guideOmega = { x: 0, y: 0, z: 0 };
        }
      }
    }

    // Phase D: Premature fuze detonation defect
    const dPlayer = length(sub(m.st.pos, targetObj.pos));
    if (m.defectKind === 'fuze-early' && !m.defectTriggered && m.st.t >= (m.defectAtS ?? 4.0) && dPlayer > m.spec.proximityM + 120) {
      m.defectTriggered = true;
      return { outcome: 'miss', cpaPos: { ...m.st.pos }, reason: 'premature fuze detonation', defect: 'fuze-early' };
    }

    // Airframe box direct contact + CPA proximity fuzing
    const tgtPrev = sub(targetObj.pos, scale(targetObj.vel, dt));
    const ca = closestApproach(sub(m.prevPos, tgtPrev), sub(m.st.vel, targetObj.vel), dt);
    const dSwept = ca.distanceM;
    const receding = dot(sub(m.st.pos, targetObj.pos), sub(m.st.vel, targetObj.vel)) > 0;
    const directBox = targetDamageSpec
      ? checkAirframeBoxHit(m.prevPos, m.st.pos, targetObj.pos, tgtPrev, targetObj.q, targetDamageSpec)
      : false;
    const proxTriggered = m.st.t > 0.8 && (
      m.spec.contactFuzed
        ? (directBox || dSwept <= 1.5)
        : (directBox || dSwept <= 5 || (dSwept <= m.spec.proximityM + friendlyProxMarginM && receding))
    );

    if (proxTriggered) {
      const cpaPos = add(m.prevPos, scale(m.st.vel, ca.t));
      if (m.defectKind === 'fuze-dud') {
        m.defectTriggered = true;
        return { outcome: 'miss', cpaPos, reason: 'warhead fuze dud (failed to detonate)', defect: 'fuze-dud' };
      }
      // Where it went off as seen from the target at that instant (the world position alone would be a fraction of a step stale).
      const rel = add(sub(m.prevPos, tgtPrev), scale(sub(m.st.vel, targetObj.vel), ca.t));
      return { outcome: 'hit', cpaPos, rel };
    }

    const gnd = Math.max(groundAt(m.st.pos.x, m.st.pos.y), 0);
    const midPos = scale(add(m.prevPos, m.st.pos), 0.5);
    const midGnd = Math.max(groundAt(midPos.x, midPos.y), 0);
    if (m.st.pos.z <= gnd || midPos.z <= midGnd) {
      const seaLevel = (midPos.z <= midGnd ? groundAt(midPos.x, midPos.y) : groundAt(m.st.pos.x, m.st.pos.y)) <= 0.1;
      const reason = m.defectTriggered
        ? 'guidance failure into surface'
        : seaLevel ? 'impacted terrain/sea (multipath)' : 'impacted terrain (terrain-masked)';
      return { outcome: 'miss', cpaPos: { ...m.st.pos }, reason, defect: m.defectTriggered ? m.defectKind : undefined };
    }

    const coastLimitS = m.spec.radar.memoryS + 1.0;
    if (m.lostTrackS > coastLimitS || m.st.t > m.spec.flight.maxFlightS || (!m.st.motorOn && m.st.speedMs < m.spec.flight.minSpeedMs)) {
      const reason = m.defectTriggered
        ? 'guidance malfunction'
        : (m.spec.guidanceMode !== 'ir' && !shooterAlive) ? 'radar destroyed/suppressed' : m.lostTrackS > coastLimitS ? 'lost lock' : 'ran out of energy';
      return { outcome: 'miss', cpaPos: { ...m.st.pos }, reason };
    }

    // (A vertical launch opens the range while it climbs and tips over; give it a few seconds after that to come round.)
    const turningOver = !!m.spec.verticalLaunch && (!m.turnedOver || m.st.t < (m.turnoverEndS ?? 0) + 4);
    if (!turningOver && m.st.t > 3 && dPlayer > 350 && receding) {
      return { outcome: 'miss', cpaPos: { ...m.st.pos }, reason: 'evaded' };
    }

    return { outcome: 'flying' };
  }
}

export interface SamThreatZone {
  uid?: string;
  pos: Vec3;
  maxRangeM: number;
  minAltM: number;
}

/**
 * Compute a clean tangential detour point around unsuppressed hostile SAM rings when flying
 * above that site's radar floor. Shared across fighterAi, wingman, and non-fighter AI.
 */
export function avoidSamThreatRings(
  pos: Vec3,
  goalPos: Vec3,
  zones: ReadonlyArray<SamThreatZone> | undefined,
  groundAt: (x: number, y: number) => number,
  options?: { ignoreUid?: string; bufferM?: number; preferLowM?: number; headingRad?: number },
): Vec3 {
  if (!zones || zones.length === 0) return goalPos;
  const bufferM = options?.bufferM ?? 3_200;
  const agl = Math.max(0, pos.z - Math.max(groundAt(pos.x, pos.y), 0));
  const segDx = goalPos.x - pos.x;
  const segDy = goalPos.y - pos.y;
  const segLenSq = segDx * segDx + segDy * segDy;
  if (segLenSq < 100) return goalPos;
  const segLen = Math.sqrt(segLenSq);

  let worstZone: SamThreatZone | null = null;
  let worstPenetration = 0;

  for (const z of zones) {
    if (options?.ignoreUid && z.uid === options.ignoreUid) continue;
    if (agl <= Math.max(40, z.minAltM * 0.85)) continue;
    const avoidR = z.maxRangeM + bufferM;
    const zx = z.pos.x - pos.x;
    const zy = z.pos.y - pos.y;
    const t = clamp((zx * segDx + zy * segDy) / segLenSq, 0, 1);
    const closestX = pos.x + segDx * t;
    const closestY = pos.y + segDy * t;
    const dLine = Math.hypot(closestX - z.pos.x, closestY - z.pos.y);
    const dNow = Math.hypot(zx, zy);
    const minD = Math.min(dLine, dNow);
    const pen = avoidR - minD;
    if (pen > worstPenetration) {
      worstPenetration = pen;
      worstZone = z;
    }
  }

  if (!worstZone) return goalPos;

  const avoidR = worstZone.maxRangeM + bufferM;
  const dxFromCenter = pos.x - worstZone.pos.x;
  const dyFromCenter = pos.y - worstZone.pos.y;
  const rNow = Math.hypot(dxFromCenter, dyFromCenter);

  if (rNow < avoidR) {
    const radAng = Math.atan2(dxFromCenter, dyFromCenter);
    const toGoalHdg = Math.atan2(segDx, segDy);
    const diff = Math.atan2(Math.sin(toGoalHdg - radAng), Math.cos(toGoalHdg - radAng));
    const hdgDiff = options?.headingRad !== undefined
      ? Math.atan2(Math.sin(options.headingRad - radAng), Math.cos(options.headingRad - radAng))
      : diff;
    const refDiff = Math.abs(diff) < 0.18 ? hdgDiff : diff;
    const slideSign = refDiff >= 0 ? 1 : -1;
    const exitHdg = radAng + slideSign * (rNow < worstZone.maxRangeM * 0.85 ? 0.45 : 0.95);
    const gnd = Math.max(groundAt(pos.x, pos.y), 0);
    const safeZ = options?.preferLowM
      ? gnd + options.preferLowM
      : Math.min(goalPos.z, Math.max(gnd + Math.max(85, worstZone.minAltM * 0.72), 140));
    return {
      x: pos.x + Math.sin(exitHdg) * Math.max(6_500, segLen * 0.4),
      y: pos.y + Math.cos(exitHdg) * Math.max(6_500, segLen * 0.4),
      z: safeZ,
    };
  }

  const baseAng = Math.atan2(worstZone.pos.x - pos.x, worstZone.pos.y - pos.y);
  const sinA = clamp(avoidR / Math.max(rNow, avoidR + 1), -0.98, 0.98);
  const tangOffset = Math.asin(sinA) + 0.14;
  const goalHdg = Math.atan2(segDx, segDy);
  const leftAng = baseAng - tangOffset;
  const rightAng = baseAng + tangOffset;
  const angDelta = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
  const leftDiff = angDelta(goalHdg, leftAng);
  const rightDiff = angDelta(goalHdg, rightAng);
  let chooseRight = rightDiff < leftDiff;
  if (Math.abs(leftDiff - rightDiff) < 0.15 && options?.headingRad !== undefined) {
    chooseRight = angDelta(options.headingRad, rightAng) <= angDelta(options.headingRad, leftAng);
  }
  const chosenHdg = chooseRight ? rightAng : leftAng;
  const stepDist = clamp(rNow * 0.65, 5_000, Math.min(segLen, 22_000));
  return {
    x: pos.x + Math.sin(chosenHdg) * stepDist,
    y: pos.y + Math.cos(chosenHdg) * stepDist,
    z: goalPos.z,
  };
}
