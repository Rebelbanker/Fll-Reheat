import { atmosphere } from '../atmosphere';
import { attitudeFromEuler } from '../attitude';
import { K_OPTICAL, K_RADAR, horizonDistanceM, lineOfSight, type LosTerrain } from '../sensors/lineOfSight';
import { DEG, G0, clamp, dot, length, normalize, sub, type Quat, type Vec3 } from '../vec';
import type { NavalGciVector } from './navalRadar';

// Historically grounded 1986 Cold War Interceptor & Carrier-Defense Fighter AI (pure sim, deterministic):
//  - Yak-38M Forger-A (TAKR Kiev): subsonic M0.90, no radar, shipborne GCI only, 37 NM leash, 2x R-60M + 23mm.
//  - MiG-23MLD Flogger-K (Airhead supplying): Sapfir-23MLA (weak look-down/ECM), 2x R-24R SARH + 2x R-60M, slash-and-extend.
//  - MiG-29 (9.12) Fulcrum-A (Airhead fighter-ops): N019 Rubin, short legs, 2x R-27R SARH + 2x R-73 IR + 30mm.
//  - Su-27S Flanker-B (Airhead fighter-ops): N001 Mech, long sweep legs, 2x R-27R SARH + 2x R-73 IR + 30mm.
//  - MiG-31 Foxhound (Akureyri BIAR): RP-31 Zaslon PESA, Mach 2.35 high-alt BVR barrier, 4x R-33 SARH (8G bomber-killer), never turns close-in.
//  - BAC Lightning F.6 (RAF Escort/QRA): Mach 2.05 twin Avon 302R, short fuel legs, 2x Red Top/AIM-9L + twin 30mm ADENs, hit-and-run escort.
// Pure simulation module — zero Three.js or DOM imports.

export type FighterAiMode = 'cap' | 'intercept' | 'dogfight' | 'extend' | 'defensive' | 'rtb';

export type FighterDoctrine =
  | 'carrier-cap'
  | 'slash-intercept'
  | 'point-defense'
  | 'sweep-intercept'
  | 'bvr-barrier'
  | 'escort-bnz';

export interface FighterRadarSpec {
  name: string;
  /** RWR threat symbol emitted to NATO Sky Guardian 200 (e.g. '23', '29', '27', '31'). */
  rwrSymbol: string;
  /** Reference clear-sky detection range against a ~5 m² fighter/bomber target (m). */
  refRangeM: number;
  /** Maximum instrumented air-to-air range (m). */
  maxRangeM: number;
  /** Half-angle azimuth search cone (degrees). */
  fovDeg: number;
  /** Half-angle vertical elevation search arc (degrees) — 1980s Soviet radars had narrower elevation bars! */
  elFovDeg?: number;
  /** Look-down ground/sea clutter SNR penalty (dB) — 1980s Soviet pulse-Doppler radars suffered heavily over mountains! */
  lookDownClutterDb: number;
  /** Zero-Doppler notch blind speed when looking down into surface clutter (m/s). */
  notchMs: number;
  /** Susceptibility to Western X-band ECM (Sky Shadow / ALQ-101): 1.0 = full dB loss, 0.7 = better ECCM. */
  ecmVulnScale: number;
  /**
   * Soviet GCI "Lazur" EMCON snap-on range (m): while vectored by GCI beyond this distance, the fighter keeps
   * its onboard radar OFF so NATO RWRs stay silent, snapping ON only for terminal lock & launch!
   * Omit or set 0 for barrier surveillance radars (MiG-31 Zaslon) that stay active continuously.
   */
  emconSnapRangeM?: number;
}

export interface FighterIrstSpec {
  name: string;
  /** Rear-hemisphere dry-power passive thermal acquisition range (m). */
  rearRangeM: number;
  /** Front-hemisphere dry-power passive thermal acquisition range (m). */
  frontRangeM: number;
  /** Detection range multiplier when target lights afterburners (reheat plume is a huge IR beacon!). */
  reheatMult: number;
  /** Half-angle IRST scan cone off the nose (degrees). */
  fovDeg: number;
}

export interface FighterCockpitViewSpec {
  /** Half-angle dead-six blind cone behind the tail where the pilot cannot visually spot an unannounced bounce (deg). */
  rearBlindHalfAngleDeg: number;
  /** Visual range multiplier off the beam/abeam (0.7 = cramped high-sill Flogger/Forger cockpit, 0.95 = bubble canopy). */
  sideLookFactor: number;
  /** Seconds of reaction delay when bounced silently (IR/gun) from inside the rear blind cone without GCI callout. */
  visualReactionDelayS: number;
}

export interface FighterAiSpec {
  /** Empty + stores baseline mass excluding fuel (kg). */
  dryMassKg: number;
  wingAreaM2: number;
  clMax: number;
  cd0Subsonic: number;
  inducedK: number;
  /** Maximum sea-level static thrust (N). */
  maxThrustSlN: number;
  /** Specific fuel consumption at combat thrust (kg / N / s). */
  sfc: number;
  /** Hard structural/operational G limit. */
  maxG: number;
  /** Maximum Mach number. */
  maxMach: number;
  /** Starting airborne fuel (kg). */
  startFuelKg: number;
  /** Reserve bingo fuel (kg) — forces RTB. */
  bingoFuelKg: number;
  /** Max distance from anchor GCI will vector (legacy fallback when gciVector is omitted). */
  carrierDefenseRadiusM: number;
  /** Max distance from anchor at which GCI (shipborne or land EWR) alerts this fighter (m). */
  gciAlertRadiusM?: number;
  /** Max chase distance from anchor before breaking off to save fuel (m). */
  maxLeashM: number;
  /** Mark-1 eyeball visual detection range (m). */
  visualRangeM: number;
  /** Tactical doctrine governing intercept, BVR illumination, and extend/turn behavior. */
  doctrine?: FighterDoctrine;
  /** Preferred CAP / barrier patrol altitude (m). */
  patrolAltM?: number;
  /** Onboard airborne intercept radar (null for radar-less Yak-38M). */
  radar?: FighterRadarSpec | null;
  /** Passive Infrared Search & Track (TP-23M, OLS-29, OEPS-27) — zero RWR emission! */
  irst?: FighterIrstSpec | null;
  /** Cockpit visibility & blind-six ergonomics (Constant Peg evaluations!). */
  cockpit?: FighterCockpitViewSpec;
  /** Constant Peg MiG-23 low-alt/transonic thrust punch multiplier below 3,500 m (default 1.0). */
  lowAltAccelBoost?: number;
  /** Constant Peg MiG-23 "Looping Hog" induced-drag energy bleed multiplier above 4.2 G (default 1.0). */
  highGDragPenalty?: number;
  /** Soviet mixed-pair salvo doctrine: ripple complementary IR missile ~2.5 s after SARH launch when inside IR range. */
  mixedSalvoDoctrine?: boolean;
  /** True if Soviet GCI vectors this fighter via stern-conversion (Zavodny Manevr) onto target's rear quarter. */
  preferSternConversion?: boolean;
  /** Close-in IR missiles carried (e.g. R-60M, R-73, Red Top, AIM-9L). */
  missiles: number;
  /** Weapon ID in weaponLibrary() for close-in IR shots. */
  missileWeaponId: string;
  /** Medium/long-range SARH BVR missiles carried (e.g. R-24R, R-27R, R-33). */
  bvrMissiles?: number;
  /** Weapon ID in weaponLibrary() for BVR SARH shots. */
  bvrWeaponId?: string;
  /** Realistic 1980s combat BVR launch window (min..max m, well below paper brochure figures!). */
  bvrMinRangeM?: number;
  bvrMaxRangeM?: number;
  /** Internal/pod cannon rounds. */
  gunRounds: number;
  /** Cannon muzzle velocity (m/s). */
  gunMuzzleMs: number;
  /** Per-shell cannon damage points for AI-vs-AI air combat (e.g. 68 for 30mm ADEN / GSh-30-1, 34 for 23mm). */
  gunDamagePoints?: number;
}

export const YAK38_FIGHTER_SPEC: FighterAiSpec = {
  dryMassKg: 7750,
  wingAreaM2: 18.5,
  clMax: 0.86,
  cd0Subsonic: 0.029,
  inducedK: 0.35,
  maxThrustSlN: 66_700,
  sfc: 0.0000285,
  maxG: 5.0,
  maxMach: 0.90,
  startFuelKg: 1950,
  bingoFuelKg: 550,
  carrierDefenseRadiusM: 52_000, // 28 NM legacy fallback around Kiev
  gciAlertRadiusM: 140_000,      // 75 NM shipborne radar alert radius
  maxLeashM: 68_500,             // 37 NM hard tether from Kiev
  visualRangeM: 14_800,          // 8 NM visual pickup (no AI radar!)
  doctrine: 'carrier-cap',
  patrolAltM: 3500,
  radar: null,
  irst: null,
  cockpit: { rearBlindHalfAngleDeg: 55, sideLookFactor: 0.70, visualReactionDelayS: 2.4 },
  preferSternConversion: true,
  missiles: 2,
  missileWeaponId: 'r-60m',
  bvrMissiles: 0,
  gunRounds: 250,
  gunMuzzleMs: 715,
  gunDamagePoints: 34,
};

export const MIG23_FIGHTER_SPEC: FighterAiSpec = {
  // Constant Peg (4477th TES) MiG-23MLD Flogger-K (shares cramped KM-1 headrest / periscope cockpit with MiG-27!):
  // Blistering low-alt transonic acceleration, awful high-G energy bleed ("Looping Hog"), huge ±52° blind six,
  // Sapfir-23MLA (narrow ±22° elevation, weak look-down/ECM, Lazur EMCON snap-on), TP-23M passive IRST,
  // 2x R-24R SARH + 2x R-60M mixed-salvo slash-and-extend!
  dryMassKg: 10_600,
  wingAreaM2: 37.3,
  clMax: 1.02,
  cd0Subsonic: 0.021,
  inducedK: 0.24,
  maxThrustSlN: 127_500,
  sfc: 0.000034,
  maxG: 6.2,
  maxMach: 1.65,
  startFuelKg: 3500,
  bingoFuelKg: 850,
  carrierDefenseRadiusM: 85_000,
  gciAlertRadiusM: 165_000,
  maxLeashM: 115_000,
  visualRangeM: 14_500,
  doctrine: 'slash-intercept',
  patrolAltM: 5200,
  radar: {
    name: 'Sapfir-23MLA (High Lark)',
    rwrSymbol: '23',
    refRangeM: 24_000,
    maxRangeM: 36_000,
    fovDeg: 52,
    elFovDeg: 22,
    lookDownClutterDb: 11.5,
    notchMs: 30,
    ecmVulnScale: 1.0,
    emconSnapRangeM: 22_000,
  },
  irst: {
    name: 'TP-23M IRST',
    rearRangeM: 12_000,
    frontRangeM: 4_500,
    reheatMult: 1.65,
    fovDeg: 30,
  },
  cockpit: { rearBlindHalfAngleDeg: 52, sideLookFactor: 0.72, visualReactionDelayS: 2.2 },
  lowAltAccelBoost: 1.16,
  highGDragPenalty: 1.55,
  mixedSalvoDoctrine: true,
  preferSternConversion: true,
  missiles: 2,
  missileWeaponId: 'r-60m',
  bvrMissiles: 2,
  bvrWeaponId: 'r-24r',
  bvrMinRangeM: 5_000,
  bvrMaxRangeM: 21_000,
  gunRounds: 200,
  gunMuzzleMs: 715,
  gunDamagePoints: 34,
};

export const MIG29_FIGHTER_SPEC: FighterAiSpec = {
  // Real-world 1986 MiG-29 (9.12) Fulcrum-A: short-legged point defense (~110 km leash), Lazur GCI radar-off ambush,
  // OLS-29 passive IRST + laser rangefinder (zero RWR warning!), N019 Rubin snaps on inside 26 km,
  // 2x R-27R SARH + 2x R-73 all-aspect IR mixed-pair salvo + 30mm GSh-30-1.
  dryMassKg: 11_600,
  wingAreaM2: 38.0,
  clMax: 1.25,
  cd0Subsonic: 0.019,
  inducedK: 0.18,
  maxThrustSlN: 162_800,
  sfc: 0.000033,
  maxG: 7.8,
  maxMach: 1.75,
  startFuelKg: 3300,
  bingoFuelKg: 850,
  carrierDefenseRadiusM: 92_000,
  gciAlertRadiusM: 175_000,
  maxLeashM: 110_000,
  visualRangeM: 16_000,
  doctrine: 'point-defense',
  patrolAltM: 5000,
  radar: {
    name: 'N019 Rubin (Slot Back)',
    rwrSymbol: '29',
    refRangeM: 34_000,
    maxRangeM: 52_000,
    fovDeg: 60,
    elFovDeg: 28,
    lookDownClutterDb: 8.5,
    notchMs: 26,
    ecmVulnScale: 0.9,
    emconSnapRangeM: 26_000,
  },
  irst: {
    name: 'OLS-29 IRST',
    rearRangeM: 18_000,
    frontRangeM: 7_500,
    reheatMult: 1.75,
    fovDeg: 45,
  },
  cockpit: { rearBlindHalfAngleDeg: 28, sideLookFactor: 0.90, visualReactionDelayS: 1.3 },
  mixedSalvoDoctrine: true,
  preferSternConversion: true,
  missiles: 2,
  missileWeaponId: 'r-73',
  bvrMissiles: 2,
  bvrWeaponId: 'r-27r',
  bvrMinRangeM: 5_500,
  bvrMaxRangeM: 26_000,
  gunRounds: 150,
  gunMuzzleMs: 860,
  gunDamagePoints: 62,
};

export const SU27_FIGHTER_SPEC: FighterAiSpec = {
  // Real-world 1986 Su-27S Flanker-B: long-range sweep interceptor (huge 6,800 kg combat fuel, 175 km leash),
  // N001 Mech radar + OEPS-27 passive IRST, 2x R-27R SARH + 2x R-73 IR mixed salvo + 30mm GSh-30-1.
  dryMassKg: 17_200,
  wingAreaM2: 62.0,
  clMax: 1.30,
  cd0Subsonic: 0.018,
  inducedK: 0.16,
  maxThrustSlN: 245_200,
  sfc: 0.000030,
  maxG: 7.8,
  maxMach: 1.85,
  startFuelKg: 6800,
  bingoFuelKg: 1300,
  carrierDefenseRadiusM: 115_000,
  gciAlertRadiusM: 200_000,
  maxLeashM: 175_000,
  visualRangeM: 17_000,
  doctrine: 'sweep-intercept',
  patrolAltM: 6500,
  radar: {
    name: 'N001 Mech (Slot Back II)',
    rwrSymbol: '27',
    refRangeM: 44_000,
    maxRangeM: 68_000,
    fovDeg: 60,
    elFovDeg: 32,
    lookDownClutterDb: 7.5,
    notchMs: 25,
    ecmVulnScale: 0.85,
    emconSnapRangeM: 32_000,
  },
  irst: {
    name: 'OEPS-27 IRST',
    rearRangeM: 22_000,
    frontRangeM: 9_000,
    reheatMult: 1.75,
    fovDeg: 55,
  },
  cockpit: { rearBlindHalfAngleDeg: 24, sideLookFactor: 0.95, visualReactionDelayS: 1.1 },
  mixedSalvoDoctrine: true,
  preferSternConversion: true,
  missiles: 2,
  missileWeaponId: 'r-73',
  bvrMissiles: 2,
  bvrWeaponId: 'r-27r',
  bvrMinRangeM: 6_000,
  bvrMaxRangeM: 30_000,
  gunRounds: 150,
  gunMuzzleMs: 860,
  gunDamagePoints: 62,
};

export const MIG31_FIGHTER_SPEC: FighterAiSpec = {
  // Real-world 1986 MiG-31 Foxhound (only if Akureyri BIAR falls): Mach 2.35 high-altitude barrier interceptor,
  // RP-31 Zaslon PESA radar (stays active & relays APD-518 mini-GCI to radar-silent MiG-29/MiG-23 below!),
  // 4x R-33 SARH (8 G bomber-killer), heavy blind-six cockpit, NEVER turns into a close-in dogfight!
  dryMassKg: 23_800,
  wingAreaM2: 61.6,
  clMax: 0.90,
  cd0Subsonic: 0.016,
  inducedK: 0.28,
  maxThrustSlN: 304_000,
  sfc: 0.000032,
  maxG: 4.8,
  maxMach: 2.35,
  startFuelKg: 12_500,
  bingoFuelKg: 2_600,
  carrierDefenseRadiusM: 160_000,
  gciAlertRadiusM: 240_000,
  maxLeashM: 220_000,
  visualRangeM: 16_000,
  doctrine: 'bvr-barrier',
  patrolAltM: 9500,
  radar: {
    name: 'RP-31 Zaslon PESA',
    rwrSymbol: '31',
    refRangeM: 68_000,
    maxRangeM: 105_000,
    fovDeg: 70,
    elFovDeg: 45,
    lookDownClutterDb: 5.5,
    notchMs: 22,
    ecmVulnScale: 0.7,
    emconSnapRangeM: 0, // Airborne barrier surveillance radar stays active!
  },
  irst: null,
  cockpit: { rearBlindHalfAngleDeg: 45, sideLookFactor: 0.75, visualReactionDelayS: 1.8 },
  missiles: 0,
  missileWeaponId: 'r-60m',
  bvrMissiles: 4,
  bvrWeaponId: 'r-33',
  bvrMinRangeM: 11_000,
  bvrMaxRangeM: 58_000,
  gunRounds: 260,
  gunMuzzleMs: 860,
  gunDamagePoints: 34,
};

export const LIGHTNING_F6_FIGHTER_SPEC: FighterAiSpec = {
  // Authentic BAC Lightning F.6 (twin Avon 302R reheated: 145.5 kN SL, 44.08 m2 60-deg notched delta, 6.5 G limit, Mach 2.05)
  // Built for high-speed QRA intercept & boom-and-zoom escort: dives from high cover onto Soviet blind-six,
  // fires Red Top / AIM-9L + twin 30mm ADENs, extends supersonically, and RTBs promptly at bingo fuel!
  dryMassKg: 14_550,
  wingAreaM2: 44.08,
  clMax: 0.96,
  cd0Subsonic: 0.015,
  inducedK: 0.25,
  maxThrustSlN: 145_540,
  sfc: 0.000044,
  maxG: 6.5,
  maxMach: 2.05,
  startFuelKg: 4200,
  bingoFuelKg: 1150,
  carrierDefenseRadiusM: 95_000,
  gciAlertRadiusM: 185_000,
  maxLeashM: 140_000,
  visualRangeM: 18_500,
  doctrine: 'escort-bnz',
  patrolAltM: 7500,
  radar: {
    name: 'AI.23B Airpass',
    rwrSymbol: 'AI',
    refRangeM: 18_000,
    maxRangeM: 28_000,
    fovDeg: 45,
    elFovDeg: 25,
    lookDownClutterDb: 15.0, // 1960s non-look-down radar!
    notchMs: 35,
    ecmVulnScale: 1.0,
  },
  irst: null,
  cockpit: { rearBlindHalfAngleDeg: 32, sideLookFactor: 0.92, visualReactionDelayS: 0.9 },
  missiles: 2,
  missileWeaponId: 'red-top',
  bvrMissiles: 0,
  gunRounds: 240, // twin 30mm ADEN Mk.4
  gunMuzzleMs: 790,
  gunDamagePoints: 68,
};

export function fighterAiSpecFor(aircraftId: string): FighterAiSpec | null {
  if (aircraftId === 'yak-38') return YAK38_FIGHTER_SPEC;
  if (aircraftId === 'mig-23mld') return MIG23_FIGHTER_SPEC;
  if (aircraftId === 'mig-29') return MIG29_FIGHTER_SPEC;
  if (aircraftId === 'su-27s') return SU27_FIGHTER_SPEC;
  if (aircraftId === 'mig-31') return MIG31_FIGHTER_SPEC;
  if (aircraftId === 'lightning-f6') return LIGHTNING_F6_FIGHTER_SPEC;
  return null;
}

export interface FighterRadarCheck {
  detected: boolean;
  rangeM: number;
  offNoseDeg: number;
  snr: number;
  lookDown: boolean;
  blockedBy: 'none' | 'cone' | 'range' | 'horizon' | 'terrain' | 'notch' | 'clutter' | 'snr' | null;
}

/**
 * Evaluate whether a fighter's onboard 1980s airborne radar detects/locks a target,
 * factoring in nose cone, 4/3-Earth horizon, mountain terrain occlusion, look-down clutter,
 * Doppler notch, and Western X-band ECM (Sky Shadow / ALQ-101).
 */
export function evaluateFighterRadar(
  radar: FighterRadarSpec,
  fighterPos: Vec3,
  fighterVel: Vec3,
  fighterFwd: Vec3,
  targetPos: Vec3,
  targetVel: Vec3,
  opts: {
    targetRcsM2?: number;
    targetEcmDb?: number;
    los: LosTerrain | null;
    groundAt: (x: number, y: number) => number;
  },
): FighterRadarCheck {
  const to = sub(targetPos, fighterPos);
  const R = length(to);
  if (R < 250 || R > radar.maxRangeM) {
    return { detected: false, rangeM: R, offNoseDeg: 180, snr: 0, lookDown: false, blockedBy: 'range' };
  }
  const dir = { x: to.x / R, y: to.y / R, z: to.z / R };
  const cosOff = clamp(dot(fighterFwd, dir), -1, 1);
  const offNoseDeg = Math.acos(cosOff) / DEG;
  if (offNoseDeg > radar.fovDeg) {
    return { detected: false, rangeM: R, offNoseDeg, snr: 0, lookDown: false, blockedBy: 'cone' };
  }
  // Vertical elevation bar limit (1980s Soviet radars like Sapfir-23MLA had narrow ±22° elevation arcs!)
  const fighterPitchDeg = Math.asin(clamp(fighterFwd.z, -1, 1)) / DEG;
  const targetElevDeg = Math.asin(clamp(dir.z, -1, 1)) / DEG;
  const relElDeg = Math.abs(targetElevDeg - fighterPitchDeg);
  if (radar.elFovDeg !== undefined && relElDeg > radar.elFovDeg) {
    return { detected: false, rangeM: R, offNoseDeg, snr: 0, lookDown: false, blockedBy: 'cone' };
  }

  const horiz = Math.hypot(to.x, to.y);
  if (horiz > horizonDistanceM(Math.max(0, fighterPos.z), Math.max(0, targetPos.z), K_RADAR)) {
    return { detected: false, rangeM: R, offNoseDeg, snr: 0, lookDown: false, blockedBy: 'horizon' };
  }
  if (opts.los && !lineOfSight(opts.los, fighterPos, targetPos, { k: K_RADAR, stepM: 400 }).clear) {
    return { detected: false, rangeM: R, offNoseDeg, snr: 0, lookDown: false, blockedBy: 'terrain' };
  }

  const targetGround = Math.max(0, opts.los ? opts.los.heightAt(targetPos.x, targetPos.y) : opts.groundAt(targetPos.x, targetPos.y));
  const targetAgl = Math.max(0, targetPos.z - targetGround);
  const elevDeg = Math.asin(clamp(dir.z, -1, 1)) / DEG;
  const lookDown = elevDeg < -1.0 || targetAgl < 650;

  // Base radar equation normalized to a ~5 m² strike/fighter target at refRangeM
  const rcsScale = Math.max(0.25, (opts.targetRcsM2 ?? 5.5) / 5.5);
  const rr = R / radar.refRangeM;
  let snr = rcsScale / Math.max(rr * rr * rr * rr, 1e-9);

  // Real 1980s Soviet look-down clutter degradation (worse over rugged land / very low AGL!)
  if (lookDown) {
    const overLand = targetGround > 2;
    const aglSeverity = clamp(1 - targetAgl / 750, 0.25, 1.0);
    const landBonus = overLand ? 1.25 : 0.85;
    const clutterDb = radar.lookDownClutterDb * aglSeverity * landBonus;
    snr *= 10 ** (-clutterDb / 10);

    // Zero-Doppler MTI/PD notch when target beams perpendicular to the interceptor's radar line
    const targetSpeed = length(targetVel);
    const radialVel = Math.abs(dot(sub(targetVel, fighterVel), dir));
    // Note: ground-clutter notch happens when target's absolute radial velocity wrt radar approaches 0 (beaming!)
    const targetRadialToFighter = Math.abs(dot(targetVel, dir));
    if (targetSpeed > 40 && (targetRadialToFighter < radar.notchMs || radialVel < radar.notchMs * 0.55)) {
      return { detected: false, rangeM: R, offNoseDeg, snr: 0, lookDown, blockedBy: 'notch' };
    }
  }

  // Western X-band ECM (Sky Shadow / ALQ-101) heavily degraded 1980s Soviet AI radars until burn-through!
  if (opts.targetEcmDb && opts.targetEcmDb > 0) {
    const lossDb = opts.targetEcmDb * radar.ecmVulnScale;
    snr *= 10 ** (-lossDb / 10);
  }

  const detected = snr >= 1.0;
  return {
    detected,
    rangeM: R,
    offNoseDeg,
    snr,
    lookDown,
    blockedBy: detected ? null : (lookDown ? 'clutter' : 'snr'),
  };
}

export interface FighterIrstCheck {
  detected: boolean;
  rangeM: number;
  offNoseDeg: number;
  blockedBy: 'cone' | 'range' | 'terrain' | 'weather' | null;
}

/**
 * Evaluate passive Soviet IRST (TP-23M on MiG-23MLD, OLS-29 on MiG-29, OEPS-27 on Su-27S).
 * Emits ZERO RF energy (invisible on NATO RWRs!), scales strongly with rear-aspect tailpipe view
 * and target afterburner reheat, and degrades in Icelandic rain/cloud!
 */
export function evaluateFighterIrst(
  irst: FighterIrstSpec,
  fighterPos: Vec3,
  fighterFwd: Vec3,
  targetPos: Vec3,
  targetVel: Vec3,
  opts: {
    targetInReheat?: boolean;
    visibilityFrac?: number;
    los: LosTerrain | null;
  },
): FighterIrstCheck {
  const to = sub(targetPos, fighterPos);
  const R = length(to);
  if (R < 150) return { detected: false, rangeM: R, offNoseDeg: 0, blockedBy: 'range' };
  const dir = { x: to.x / R, y: to.y / R, z: to.z / R };
  const offNoseDeg = Math.acos(clamp(dot(fighterFwd, dir), -1, 1)) / DEG;
  if (offNoseDeg > irst.fovDeg) {
    return { detected: false, rangeM: R, offNoseDeg, blockedBy: 'cone' };
  }
  if (opts.los && !lineOfSight(opts.los, fighterPos, targetPos, { k: K_OPTICAL, stepM: 350 }).clear) {
    return { detected: false, rangeM: R, offNoseDeg, blockedBy: 'terrain' };
  }
  const vis = clamp(opts.visibilityFrac ?? 1.0, 0.15, 1.0);
  const tSpd = length(targetVel);
  const tFwd = tSpd > 1 ? { x: targetVel.x / tSpd, y: targetVel.y / tSpd, z: targetVel.z / tSpd } : { x: 1, y: 0, z: 0 };
  // tailDot = +1 when looking directly up the target's tailpipe, -1 when head-on
  const tailDot = clamp(dot(dir, tFwd), -1, 1);
  const rearFrac = (tailDot + 1) * 0.5;
  const baseRange = irst.frontRangeM + (irst.rearRangeM - irst.frontRangeM) * rearFrac;
  const maxR = baseRange * (opts.targetInReheat ? irst.reheatMult : 1.0) * vis;
  if (R > maxR) {
    return { detected: false, rangeM: R, offNoseDeg, blockedBy: vis < 0.7 ? 'weather' : 'range' };
  }
  return { detected: true, rangeM: R, offNoseDeg, blockedBy: null };
}

/**
 * Check whether a threat at `threatPos` sits inside the fighter pilot's rear cockpit blind-six dead zone
 * (e.g., Constant Peg's famous ±52° KM-1 headrest / canopy-periscope blind cone on MiG-23/27 Flogger & Yak-38M!).
 */
export function isInCockpitBlindSix(
  fighterPos: Vec3,
  fighterFwd: Vec3,
  threatPos: Vec3,
  rearBlindHalfAngleDeg: number,
): boolean {
  const to = sub(threatPos, fighterPos);
  const R = length(to);
  if (R < 1) return false;
  const dir = { x: to.x / R, y: to.y / R, z: to.z / R };
  // Angle from directly behind the tail (-fighterFwd)
  const cosFromTail = clamp(-dot(fighterFwd, dir), -1, 1);
  const fromTailDeg = Math.acos(cosFromTail) / DEG;
  return fromTailDeg <= rearBlindHalfAngleDeg;
}

export interface FighterAiState {
  spec: FighterAiSpec;
  mode: FighterAiMode;
  pos: Vec3;
  vel: Vec3;
  q: Quat;
  headingRad: number;
  pitchRad: number;
  bankRad: number;
  speedMs: number;
  fuelKg: number;
  /** Close-in IR missiles left (R-60M / R-73 / Red Top / AIM-9L). */
  missilesLeft: number;
  /** Medium/long-range SARH BVR missiles left (R-24R / R-27R / R-33). */
  bvrMissilesLeft: number;
  missileCooldownS: number;
  gunRoundsLeft: number;
  gunBurstLeftS: number;
  gunCooldownS: number;
  gunAccS: number;
  /** Anchor point (live Kiev carrier position in campaign, TSR-2 escort position, or airhead/patrol zone). */
  homePos: Vec3;
  /** Permanent base/carrier RTB recovery coordinate (used when an escorting Lightning F.6 hits bingo fuel!). */
  rtbPos?: Vec3;
  /** True when operating off Kiev carrier (strict short range & GCI umbrella). */
  carrierTethered: boolean;
  /** True when this friendly NATO fighter (e.g. RAF Lightning F.6) is escorting the player's TSR-2 package. */
  escortPlayer?: boolean;
  /** ID of the currently engaged enemy aircraft ('me' or another CombatTarget.id). */
  targetId?: string | null;
  /** Orbit angle (rad) while flying CAP / barrier patrol / high-cover escort. */
  capAngleRad: number;
  /** Defensive break direction (+1 right / -1 left). */
  breakSign: 1 | -1;
  /** Last computed load factor (G) for telemetry & tests. */
  lastG: number;
  /** True when actively alerted & vectored by Soviet shipborne, land EWR, or MiG-31 airborne GCI. */
  gciAlerted: boolean;
  /** Name of the Soviet ship, EWR, or MiG-31 currently vectoring this fighter. */
  gciDetectedBy: string | null;
  /** Name of the GCI radar providing the track. */
  gciRadarName: string | null;
  /** True when flying toward a coasted GCI memory point after target masked. */
  gciCoasting: boolean;
  /** True while this fighter's onboard radar is actively transmitting (false during Lazur radar-off EMCON!). */
  radarEmitting: boolean;
  /** True when onboard airborne radar currently holds a valid track/lock on the target. */
  radarLocked: boolean;
  /** True when passive IRST (TP-23M / OLS-29 / OEPS-27) holds a silent thermal track (zero RWR warning!). */
  irstLocked: boolean;
  /** True while holding STT illumination for an in-flight SARH missile (R-24R / R-27R / R-33). */
  illuminating: boolean;
  /** Seconds remaining on a hit-and-run supersonic extension after a slash pass. */
  extendTimerS: number;
  /** Countdown (s) until the complementary IR missile of a Soviet mixed-pair SARH+IR salvo fires. */
  salvoFollowupS: number;
  /** Queued weapon ID for the mixed-pair salvo follow-up shot. */
  salvoWeaponId: string | null;
  /** Welded-wing disorientation timer (s) when a Soviet flight lead is splashed! */
  disorientedS: number;
  /** Accumulated reaction time (s) when bounced silently from inside cockpit blind-six. */
  threatReactAccS: number;
}

export interface FighterAiStepInput {
  dt: number;
  hostilitiesOpen: boolean;
  /** Engaged target position (player aircraft, or opponent AI aircraft in team-vs-team combat). */
  playerPos: Vec3;
  playerVel: Vec3;
  playerInReheat: boolean;
  playerAlive: boolean;
  /** When false (e.g. Lightning F.6 escort with no red bandits in range), fighter stays on high-cover escort / CAP. */
  hasHostileTarget?: boolean;
  /** Live target RCS (m²) and active X-band ECM jamming (dB) for onboard airborne radar physics. */
  playerRcsM2?: number;
  playerEcmDb?: number;
  /** Live Kiev carrier position (null if Kiev is sunk/burning or in Free Flight). */
  carrierPos: Vec3 | null;
  /** Live escorted friendly position (e.g. player's TSR-2) for RAF Lightning F.6 escort flights. */
  escortAnchorPos?: Vec3 | null;
  /**
   * Live Soviet shipborne / land EWR / MiG-31 airborne GCI vector (from NavalRadarNetwork).
   * - `NavalGciVector`: Soviet GCI has a confirmed (or coasting) track and is vectoring this fighter.
   * - `null`: GCI network is active, and NO ship/EWR/MiG-31 currently sees an intruder in range.
   * - `undefined`: Legacy standalone call without NavalRadarNetwork (falls back to carrierDefenseRadiusM).
   */
  gciVector?: NavalGciVector | null;
  /** True if this fighter currently has a live SARH missile in flight requiring STT illumination. */
  sarhMissileInFlight?: boolean;
  /** True if a hostile missile is closing on this fighter within 6.5 km. */
  missileThreatClosing: boolean;
  /** Optional world position of the closing missile (checks cockpit blind-six reaction lag!). */
  missileThreatPos?: Vec3 | null;
  /** True if the closing missile is passive IR (Red Top / AIM-9L / R-60M / R-73) with no RWR launch warning. */
  missileThreatIsIr?: boolean;
  /** Optical/IR atmospheric clarity (0..1) for IRST and visual pickup degradation in Icelandic cloud/rain. */
  visibilityFrac?: number;
  los: LosTerrain | null;
  groundAt: (x: number, y: number) => number;
  /** Skill scale from campaign difficulty (0.65 rookie .. 1.15 ace). */
  skill: number;
}

export interface FighterAiStepOutput {
  /** True on a tick when any missile (BVR SARH or close-in IR) is launched. */
  launchMissile: boolean;
  /** Exact weapon ID launched this tick ('r-24r', 'r-27r', 'r-33', 'r-60m', 'r-73', 'red-top', 'aim-9l'), or null. */
  launchWeaponId: string | null;
  fireGunShells: Array<{ pos: Vec3; vel: Vec3 }>;
  gunBurstStarted: boolean;
  modeChanged: FighterAiMode | null;
}

export function createFighterAi(
  pos: Vec3,
  headingRad: number,
  speedMs: number,
  homePos: Vec3,
  carrierTethered: boolean,
  spec: FighterAiSpec = YAK38_FIGHTER_SPEC,
): FighterAiState {
  const sp = clamp(speedMs, 145, Math.max(320, spec.maxMach * 300));
  const vel: Vec3 = { x: Math.sin(headingRad) * sp, y: Math.cos(headingRad) * sp, z: 0 };
  return {
    spec,
    mode: 'cap',
    pos: { ...pos },
    vel,
    q: attitudeFromEuler(headingRad, 0, 0),
    headingRad,
    pitchRad: 0,
    bankRad: 0,
    speedMs: sp,
    fuelKg: spec.startFuelKg,
    missilesLeft: spec.missiles,
    bvrMissilesLeft: spec.bvrMissiles ?? 0,
    missileCooldownS: 3.0,
    gunRoundsLeft: spec.gunRounds,
    gunBurstLeftS: 0,
    gunCooldownS: 0,
    gunAccS: 0,
    homePos: { ...homePos },
    rtbPos: { ...homePos },
    carrierTethered,
    capAngleRad: headingRad,
    breakSign: 1,
    lastG: 1,
    gciAlerted: false,
    gciDetectedBy: null,
    gciRadarName: null,
    gciCoasting: false,
    radarEmitting: Boolean(spec.radar && !(spec.radar.emconSnapRangeM && spec.radar.emconSnapRangeM > 0)),
    radarLocked: false,
    irstLocked: false,
    illuminating: false,
    extendTimerS: 0,
    salvoFollowupS: 0,
    salvoWeaponId: null,
    disorientedS: 0,
    threatReactAccS: 0,
  };
}

function wrapPi(a: number): number {
  let r = a;
  while (r > Math.PI) r -= Math.PI * 2;
  while (r < -Math.PI) r += Math.PI * 2;
  return r;
}

/** Step one physics + tactical AI tick for a carrier-defense or Soviet/NATO interceptor. */
export function stepFighterAi(st: FighterAiState, inp: FighterAiStepInput): FighterAiStepOutput {
  const { spec } = st;
  const { dt } = inp;
  const prevMode = st.mode;
  const out: FighterAiStepOutput = { launchMissile: false, launchWeaponId: null, fireGunShells: [], gunBurstStarted: false, modeChanged: null };

  if (st.carrierTethered && inp.carrierPos) {
    st.homePos.x = inp.carrierPos.x;
    st.homePos.y = inp.carrierPos.y;
    st.homePos.z = inp.carrierPos.z;
    st.rtbPos = { ...inp.carrierPos };
  } else if (st.escortPlayer && inp.escortAnchorPos) {
    st.homePos.x = inp.escortAnchorPos.x;
    st.homePos.y = inp.escortAnchorPos.y;
    st.homePos.z = inp.escortAnchorPos.z;
  }

  st.missileCooldownS = Math.max(0, st.missileCooldownS - dt);
  st.gunCooldownS = Math.max(0, st.gunCooldownS - dt);
  st.extendTimerS = Math.max(0, st.extendTimerS - dt);
  st.disorientedS = Math.max(0, st.disorientedS - dt);
  if (st.salvoFollowupS > 0) st.salvoFollowupS = Math.max(0, st.salvoFollowupS - dt);

  const hasTarget = (inp.hasHostileTarget ?? true) && inp.playerAlive;
  const toPlayer = sub(inp.playerPos, st.pos);
  const distToPlayer = length(toPlayer);
  const distFromHome = Math.hypot(st.pos.x - st.homePos.x, st.pos.y - st.homePos.y);
  const playerDistFromHome = Math.hypot(inp.playerPos.x - st.homePos.x, inp.playerPos.y - st.homePos.y);

  const cosP0 = Math.cos(st.pitchRad);
  const curFwd: Vec3 = {
    x: Math.sin(st.headingRad) * cosP0,
    y: Math.cos(st.headingRad) * cosP0,
    z: Math.sin(st.pitchRad),
  };

  // ---- 1. Sensor & Tactical Mode Selection (Lazur GCI + EMCON Radar + Passive IRST + Cockpit Blind-Six) ----
  const bingo = st.fuelKg <= spec.bingoFuelKg;
  const totalMissiles = st.missilesLeft + st.bvrMissilesLeft;
  const outOfWeapons = totalMissiles === 0 && st.gunRoundsLeft <= 10;
  const doctrine = spec.doctrine ?? 'carrier-cap';
  const pastLeash = st.carrierTethered
    ? distFromHome > spec.maxLeashM
    : st.escortPlayer
      ? distFromHome > Math.min(spec.maxLeashM, 75_000)
      : distFromHome > Math.max(spec.maxLeashM, 110_000);

  const hasExplicitGci = inp.gciVector !== undefined;
  const gciVec = inp.gciVector ?? null;
  const gciDetected = hasTarget && (hasExplicitGci
    ? gciVec !== null
    : (st.carrierTethered
        ? (inp.carrierPos !== null && playerDistFromHome <= spec.carrierDefenseRadiusM)
        : distToPlayer <= spec.carrierDefenseRadiusM));

  // Constant Peg cockpit visibility & rear blind-six cone (cramped KM-1 headrest on MiG-23/27 & Yak-38M!)
  const cockpit = spec.cockpit;
  const dirToTarget0 = distToPlayer > 1 ? { x: toPlayer.x / distToPlayer, y: toPlayer.y / distToPlayer, z: toPlayer.z / distToPlayer } : curFwd;
  const offNose0Deg = Math.acos(clamp(dot(curFwd, dirToTarget0), -1, 1)) / DEG;
  const inBlindSix = Boolean(
    hasTarget && cockpit && isInCockpitBlindSix(st.pos, curFwd, inp.playerPos, cockpit.rearBlindHalfAngleDeg),
  );
  const visClarity = clamp(inp.visibilityFrac ?? 1.0, 0.25, 1.0);
  const aspectVisScale = cockpit && offNose0Deg > 55 ? cockpit.sideLookFactor : 1.0;
  const effVisualRange = spec.visualRangeM * aspectVisScale * visClarity;
  const visualDetected = hasTarget
    && (!inBlindSix || distToPlayer < 450)
    && distToPlayer <= effVisualRange
    && (!inp.los || lineOfSight(inp.los, st.pos, inp.playerPos, { k: K_OPTICAL, stepM: 400 }).clear);

  // Passive IRST check (TP-23M / OLS-29 / OEPS-27) — ZERO RWR signature! Works even during Lazur radar-off EMCON!
  const irstCheck = (spec.irst && hasTarget && inp.hostilitiesOpen && !bingo && !pastLeash)
    ? evaluateFighterIrst(spec.irst, st.pos, curFwd, inp.playerPos, inp.playerVel, {
        targetInReheat: inp.playerInReheat,
        visibilityFrac: visClarity,
        los: inp.los,
      })
    : null;
  const irstDetected = Boolean(irstCheck?.detected);

  // Soviet Lazur GCI radar-off EMCON: while vectored by GCI beyond emconSnapRangeM, keep onboard radar OFF
  // so NATO RWRs stay dark! Radar snaps ON inside firing basket, during SARH illumination, or when GCI is lost.
  const emconSnap = spec.radar?.emconSnapRangeM ?? 0;
  if (!spec.radar || !inp.hostilitiesOpen || bingo || pastLeash || !hasTarget) {
    st.radarEmitting = false;
  } else if (emconSnap > 0 && hasExplicitGci && gciDetected && !inp.sarhMissileInFlight && distToPlayer > emconSnap) {
    st.radarEmitting = false;
  } else {
    st.radarEmitting = true;
  }

  // Onboard airborne intercept radar check (only when radarEmitting is true!)
  const radarCheck = (spec.radar && st.radarEmitting && hasTarget)
    ? evaluateFighterRadar(spec.radar, st.pos, st.vel, curFwd, inp.playerPos, inp.playerVel, {
        targetRcsM2: inp.playerRcsM2,
        targetEcmDb: inp.playerEcmDb,
        los: inp.los,
        groundAt: inp.groundAt,
      })
    : null;
  const radarDetected = Boolean(radarCheck?.detected);

  st.gciAlerted = inp.hostilitiesOpen && gciDetected && !bingo && !outOfWeapons && !pastLeash;
  st.gciDetectedBy = st.gciAlerted ? (gciVec?.detectedByName ?? 'Soviet GCI') : null;
  st.gciRadarName = st.gciAlerted ? (gciVec?.radarName ?? 'Air-Search Radar') : null;
  st.gciCoasting = st.gciAlerted && Boolean(gciVec && !gciVec.fresh);

  const targetAlive = gciVec ? (gciVec.isPlayer ? inp.playerAlive : true) : hasTarget;
  const canEngage = inp.hostilitiesOpen && targetAlive && !bingo && !outOfWeapons && !pastLeash
    && (gciDetected || radarDetected || irstDetected || visualDetected);

  // BVR-barrier (MiG-31), slash-intercept (MiG-23MLD), and escort-bnz (Lightning F.6) extend supersonically instead of turning slow!
  const avoidsTurnfight = doctrine === 'bvr-barrier' || doctrine === 'slash-intercept' || doctrine === 'escort-bnz';
  if (avoidsTurnfight && canEngage && !inp.sarhMissileInFlight) {
    const tooClose = doctrine === 'bvr-barrier' ? distToPlayer < 9_500 : doctrine === 'escort-bnz' ? distToPlayer < 1_600 : distToPlayer < 2_400;
    const passingAbeam = distToPlayer < 5_000 && dot(curFwd, normalize(toPlayer)) < 0.05;
    if (tooClose || passingAbeam) {
      st.extendTimerS = doctrine === 'bvr-barrier' ? 18 : doctrine === 'escort-bnz' ? 12 : 11;
    }
  }

  const closeMerge = !avoidsTurnfight && (
    visualDetected
    || (irstDetected && distToPlayer <= 10_000)
    || (gciDetected && (!gciVec || (gciVec.isPlayer && gciVec.fresh)) && distToPlayer <= 16_000 && (!inp.los || lineOfSight(inp.los, st.pos, inp.playerPos, { k: K_OPTICAL, stepM: 400 }).clear))
  );

  // Cockpit blind-six reaction lag against silent IR bounces (e.g. Lightning F.6 Red Top from high six!)
  let defensiveBreak = false;
  if (inp.missileThreatClosing && inp.hostilitiesOpen) {
    const mInBlindSix = Boolean(
      inp.missileThreatIsIr && inp.missileThreatPos && cockpit
      && isInCockpitBlindSix(st.pos, curFwd, inp.missileThreatPos, cockpit.rearBlindHalfAngleDeg),
    );
    if (mInBlindSix && !gciDetected) {
      st.threatReactAccS += dt;
      const delayNeed = (cockpit?.visualReactionDelayS ?? 1.5) / clamp(inp.skill, 0.75, 1.2);
      defensiveBreak = st.threatReactAccS >= delayNeed;
    } else {
      st.threatReactAccS = 0;
      defensiveBreak = true;
    }
  } else {
    st.threatReactAccS = 0;
  }

  if (defensiveBreak) {
    st.mode = 'defensive';
  } else if (bingo || pastLeash || (outOfWeapons && (st.carrierTethered || doctrine === 'bvr-barrier' || doctrine === 'escort-bnz'))) {
    st.mode = 'rtb';
  } else if (st.extendTimerS > 0 && canEngage && !inp.sarhMissileInFlight) {
    st.mode = 'extend';
  } else if (canEngage) {
    st.mode = closeMerge ? 'dogfight' : 'intercept';
  } else {
    st.mode = 'cap';
  }
  if (st.mode !== prevMode) out.modeChanged = st.mode;

  st.radarLocked = radarDetected && (st.mode === 'intercept' || st.mode === 'dogfight');
  st.irstLocked = irstDetected && (st.mode === 'intercept' || st.mode === 'dogfight');
  st.illuminating = st.radarLocked && Boolean(inp.sarhMissileInFlight);

  // ---- 2. Desired Steering Target & Throttle ----
  let targetPos: Vec3;
  let throttle = 0.78;
  let desiredMaxG = 3.5;

  if (st.disorientedS > 0 && st.mode !== 'defensive') {
    // Welded-wing disorientation right after flight lead is shot down: brief hesitation before regaining SA
    const holdHdg = st.headingRad + st.breakSign * 0.25;
    targetPos = {
      x: st.pos.x + Math.sin(holdHdg) * 6000,
      y: st.pos.y + Math.cos(holdHdg) * 6000,
      z: st.pos.z,
    };
    throttle = 0.85;
    desiredMaxG = 2.2;
  } else if (st.mode === 'defensive') {
    const threatVec = inp.missileThreatPos ? sub(inp.missileThreatPos, st.pos) : toPlayer;
    const threatHdg = Math.atan2(threatVec.x, threatVec.y);
    const breakHdg = threatHdg + st.breakSign * (Math.PI * 0.55);
    targetPos = {
      x: st.pos.x + Math.sin(breakHdg) * 4000,
      y: st.pos.y + Math.cos(breakHdg) * 4000,
      z: Math.max(400, st.pos.z - 500),
    };
    throttle = 1.0;
    desiredMaxG = spec.maxG;
  } else if (st.mode === 'extend') {
    // Hit-and-run supersonic extension away from target to reset BVR/slash geometry (never slow down into a turnfight!)
    const awayHdg = Math.atan2(-toPlayer.x, -toPlayer.y);
    targetPos = {
      x: st.pos.x + Math.sin(awayHdg) * 18_000,
      y: st.pos.y + Math.cos(awayHdg) * 18_000,
      z: Math.max(spec.patrolAltM ?? 5500, st.pos.z + (doctrine === 'escort-bnz' ? 1200 : 600)),
    };
    throttle = 1.0;
    desiredMaxG = 3.2;
  } else if (st.mode === 'rtb') {
    const rtb = st.rtbPos ?? st.homePos;
    targetPos = { x: rtb.x, y: rtb.y, z: 2200 };
    throttle = 0.74;
    desiredMaxG = 2.4;
  } else if (st.mode === 'cap') {
    const capR = st.escortPlayer ? 11_000 : st.carrierTethered ? 12_000 : (doctrine === 'bvr-barrier' ? 35_000 : 20_000);
    st.capAngleRad += (st.speedMs / capR) * dt;
    const capZ = st.escortPlayer
      ? clamp(st.homePos.z + 2200, 4500, 9500)
      : (spec.patrolAltM ?? (st.carrierTethered ? 3500 : 5000));
    targetPos = {
      x: st.homePos.x + Math.cos(st.capAngleRad) * capR,
      y: st.homePos.y + Math.sin(st.capAngleRad) * capR,
      z: capZ,
    };
    throttle = 0.72;
    desiredMaxG = 2.2;
  } else if (st.mode === 'intercept') {
    // Holding STT illumination for an in-flight SARH missile: fly a steady crank/lead within radar gimbal!
    if (st.illuminating) {
      const leadT = clamp(distToPlayer / Math.max(st.speedMs * 1.6, 280), 0.5, 12);
      targetPos = {
        x: inp.playerPos.x + inp.playerVel.x * leadT * 0.5,
        y: inp.playerPos.y + inp.playerVel.y * leadT * 0.5,
        z: clamp(doctrine === 'bvr-barrier' ? Math.max(7500, inp.playerPos.z + 1500) : inp.playerPos.z + 600, 500, 12_000),
      };
      throttle = 0.92;
      desiredMaxG = 3.0;
    } else if (doctrine === 'escort-bnz' && distToPlayer > 4_000) {
      // RAF Lightning F.6 hit-and-run escort: dive from high cover onto the Soviet bandit's rear quarter (blind six!)
      const tSpd = length(inp.playerVel);
      const tvx = tSpd > 10 ? inp.playerVel.x / tSpd : 0;
      const tvy = tSpd > 10 ? inp.playerVel.y / tSpd : 1;
      const leadT = clamp(distToPlayer / Math.max(st.speedMs * 1.35, 320), 0.8, 12);
      const behind = clamp(distToPlayer * 0.12, 900, 2_200);
      targetPos = {
        x: inp.playerPos.x + inp.playerVel.x * leadT * 0.55 - tvx * behind,
        y: inp.playerPos.y + inp.playerVel.y * leadT * 0.55 - tvy * behind,
        z: clamp(inp.playerPos.z + (distToPlayer > 10_000 ? 1200 : 350), 400, 12_500),
      };
      throttle = 1.0;
      desiredMaxG = 4.6;
    } else if (gciVec && !visualDetected && !radarDetected && !irstDetected) {
      targetPos = { ...gciVec.interceptPos };
      throttle = 1.0;
      desiredMaxG = 4.2;
    } else {
      const leadT = clamp(distToPlayer / Math.max(st.speedMs * 1.4, 240), 0.5, 18);
      targetPos = {
        x: inp.playerPos.x + inp.playerVel.x * leadT * 0.65,
        y: inp.playerPos.y + inp.playerVel.y * leadT * 0.65,
        z: clamp(doctrine === 'bvr-barrier' ? Math.max(8000, inp.playerPos.z + 1800) : inp.playerPos.z + 350, 400, 12_500),
      };
      throttle = 1.0;
      desiredMaxG = doctrine === 'bvr-barrier' ? 3.2 : 4.5;
    }
  } else {
    const leadT = clamp(distToPlayer / spec.gunMuzzleMs, 0.15, 2.5);
    targetPos = {
      x: inp.playerPos.x + inp.playerVel.x * leadT,
      y: inp.playerPos.y + inp.playerVel.y * leadT,
      z: clamp(inp.playerPos.z + inp.playerVel.z * leadT, 250, 10_500),
    };
    throttle = 1.0;
    desiredMaxG = spec.maxG * clamp(inp.skill, 0.75, 1.05);
  }

  // ---- 3. Energy-Maneuverability Flight Physics (Subsonic Yak-38M vs Supersonic Interceptors + Constant Peg Flogger) ----
  const atm = atmosphere(Math.max(0, st.pos.z));
  const massKg = spec.dryMassKg + Math.max(0, st.fuelKg);
  const weightN = massKg * G0;
  const q = 0.5 * atm.density * st.speedMs * st.speedMs;
  const mach = st.speedMs / Math.max(atm.soundSpeed, 250);

  const gAeroMax = (q * spec.wingAreaM2 * spec.clMax) / weightN;
  const gAvail = clamp(Math.min(desiredMaxG, spec.maxG, gAeroMax), 1.25, spec.maxG);

  const dx = targetPos.x - st.pos.x;
  const dy = targetPos.y - st.pos.y;
  const horiz = Math.max(1, Math.hypot(dx, dy));
  const wantHdg = Math.atan2(dx, dy);
  let wantPitch = clamp(Math.atan2(targetPos.z - st.pos.z, horiz), -0.45, 0.42);
  const floorZ = Math.max(0, inp.groundAt(st.pos.x + st.vel.x * 2, st.pos.y + st.vel.y * 2)) + 220;
  if (st.pos.z < floorZ + 180) wantPitch = Math.max(wantPitch, 0.25);

  const hdgErr = wrapPi(wantHdg - st.headingRad);
  const maxLatG = Math.sqrt(Math.max(0.2, gAvail * gAvail - 1));
  const maxTurnRateRadS = (G0 * maxLatG) / Math.max(st.speedMs, 110);
  const cmdTurnRate = clamp(hdgErr * 1.45, -maxTurnRateRadS, maxTurnRateRadS);
  st.headingRad = wrapPi(st.headingRad + cmdTurnRate * dt);

  const pitchErr = wantPitch - st.pitchRad;
  const maxPitchRate = clamp(0.45 * (gAvail / 4), 0.15, 0.55);
  st.pitchRad = clamp(st.pitchRad + clamp(pitchErr * 1.8, -maxPitchRate, maxPitchRate) * dt, -0.55, 0.48);

  const latAccel = cmdTurnRate * st.speedMs;
  const targetBank = clamp(Math.atan2(latAccel, G0), -1.36, 1.36);
  st.bankRad += (targetBank - st.bankRad) * Math.min(1, dt * 4.5);

  const gPulled = Math.min(gAvail, Math.hypot(1, latAccel / G0) + Math.abs(pitchErr) * 0.8);
  st.lastG = gPulled;

  const sigma = atm.density / 1.225;
  const isSupersonic = spec.maxMach > 1.05;
  const machThrustLapse = isSupersonic
    ? (mach > 0.9 ? 1.0 + Math.min(0.75, (mach - 0.9) * 0.55) : 1 - mach * 0.1)
    : (mach > 0.75 ? Math.max(0.55, 1 - (mach - 0.75) * 1.1) : 1 - mach * 0.22);
  const lowAltBoost = (spec.lowAltAccelBoost && st.pos.z < 3500 && mach > 0.65) ? spec.lowAltAccelBoost : 1.0;
  const thrustN = st.fuelKg > 0 ? throttle * spec.maxThrustSlN * Math.pow(sigma, isSupersonic ? 0.68 : 0.82) * machThrustLapse * lowAltBoost : 0;

  const transonicCd = isSupersonic
    ? (mach > 0.88 && mach < 1.35 ? 0.012 * Math.exp(-(((mach - 1.08) / 0.18) ** 2)) : mach >= 1.35 ? 0.006 : 0)
    : (mach > 0.78 ? Math.pow((mach - 0.78) / 0.14, 2) * 0.055 : 0);
  const cl = clamp((weightN * gPulled) / Math.max(q * spec.wingAreaM2, 1), 0, spec.clMax * 1.05);
  const highGMult = (spec.highGDragPenalty && gPulled > 4.2) ? spec.highGDragPenalty : 1.0;
  const cd = spec.cd0Subsonic + transonicCd + spec.inducedK * highGMult * cl * cl;
  const dragN = q * spec.wingAreaM2 * cd;

  const accelMs2 = (thrustN - dragN) / massKg - G0 * Math.sin(st.pitchRad);
  const maxSpeedAtAlt = spec.maxMach * atm.soundSpeed;
  st.speedMs = clamp(st.speedMs + accelMs2 * dt, 118, maxSpeedAtAlt);

  st.fuelKg = Math.max(0, st.fuelKg - thrustN * spec.sfc * dt);

  const cosP = Math.cos(st.pitchRad);
  const fwd: Vec3 = {
    x: Math.sin(st.headingRad) * cosP,
    y: Math.cos(st.headingRad) * cosP,
    z: Math.sin(st.pitchRad),
  };
  st.vel = { x: fwd.x * st.speedMs, y: fwd.y * st.speedMs, z: fwd.z * st.speedMs };
  st.pos.x += st.vel.x * dt;
  st.pos.y += st.vel.y * dt;
  st.pos.z = Math.max(floorZ * 0.5, st.pos.z + st.vel.z * dt);
  st.q = attitudeFromEuler(st.headingRad, st.pitchRad, st.bankRad);

  // ---- 4. Weapons Employment (BVR SARH + Mixed-Pair Salvo + Passive IRST IR + Internal Cannon) ----
  if ((st.mode === 'intercept' || st.mode === 'dogfight') && inp.hostilitiesOpen && hasTarget && st.disorientedS <= 0) {
    const dirToPlayer = normalize(toPlayer);
    const cosOffNose = fwd.x * dirToPlayer.x + fwd.y * dirToPlayer.y + fwd.z * dirToPlayer.z;
    const offNoseDeg = (Math.acos(clamp(cosOffNose, -1, 1)) * 180) / Math.PI;

    // 4a. Medium/Long-Range SARH BVR Shot (R-24R / R-27R / R-33): requires live onboard radar lock & no SARH already in flight!
    if (
      st.bvrMissilesLeft > 0
      && spec.bvrWeaponId
      && st.radarLocked
      && !inp.sarhMissileInFlight
      && st.missileCooldownS <= 0
      && distToPlayer >= (spec.bvrMinRangeM ?? 5_000)
      && distToPlayer <= (spec.bvrMaxRangeM ?? 26_000)
      && offNoseDeg <= 22
    ) {
      st.bvrMissilesLeft--;
      st.missileCooldownS = 12.0 / clamp(inp.skill, 0.75, 1.2);
      st.illuminating = true;
      out.launchMissile = true;
      out.launchWeaponId = spec.bvrWeaponId;
      // Soviet 1980s Mixed-Pair Salvo Doctrine: queue complementary IR missile ~2.4 s behind the SARH shot!
      if (spec.mixedSalvoDoctrine && st.missilesLeft > 0) {
        st.salvoFollowupS = 2.4;
        st.salvoWeaponId = spec.missileWeaponId;
      }
    }

    // 4b. Close-In IR Shot (R-60M / R-73 / Red Top / AIM-9L) — works via visual, passive IRST ambush, OR mixed-salvo double-tap!
    const salvoReady = Boolean(st.salvoWeaponId && st.salvoFollowupS <= 0 && st.missilesLeft > 0);
    if (!out.launchMissile && st.missilesLeft > 0 && (st.missileCooldownS <= 0 || salvoReady)) {
      const pSpd = Math.max(1, length(inp.playerVel));
      const pFwd = { x: inp.playerVel.x / pSpd, y: inp.playerVel.y / pSpd, z: inp.playerVel.z / pSpd };
      const tailDot = dirToPlayer.x * pFwd.x + dirToPlayer.y * pFwd.y + dirToPlayer.z * pFwd.z;
      const rearQuarter = tailDot > 0.25;
      const wid = salvoReady ? st.salvoWeaponId! : spec.missileWeaponId;
      const isR73 = wid === 'r-73';
      const isAim9L = wid === 'aim-9l';
      const isRedTop = wid === 'red-top';
      let maxIrRange = isR73
        ? (rearQuarter ? 7_500 : inp.playerInReheat ? 5_800 : 4_200)
        : isAim9L
          ? (rearQuarter ? 7_200 : inp.playerInReheat ? 5_400 : 3_800)
          : isRedTop
            ? (rearQuarter ? 6_500 : inp.playerInReheat ? 4_600 : 2_800)
            : (rearQuarter ? 4_200 : inp.playerInReheat ? 3_200 : 2_100);
      if (salvoReady) maxIrRange *= 1.25; // Soviet ripple doctrine stretches IR envelope right behind SARH
      const maxOffDeg = isR73 ? 34 : isAim9L ? 26 : isRedTop ? 22 : 17;

      if (
        (visualDetected || st.irstLocked || st.radarLocked || st.mode === 'dogfight')
        && distToPlayer >= 750
        && distToPlayer <= maxIrRange
        && offNoseDeg <= maxOffDeg
      ) {
        st.missilesLeft--;
        st.salvoWeaponId = null;
        st.salvoFollowupS = 0;
        st.missileCooldownS = 9.0 / clamp(inp.skill, 0.75, 1.2);
        out.launchMissile = true;
        out.launchWeaponId = wid;
      }
    }

    // 4c. Internal / Pod Cannon (< 1,150 m, tight boresight lead cone; allowed during escort-bnz & slash passes too!)
    const canGun = st.mode === 'dogfight' || doctrine === 'escort-bnz' || doctrine === 'slash-intercept';
    if (canGun && st.gunRoundsLeft > 0 && distToPlayer <= 1150 && distToPlayer >= 180) {
      const tof = distToPlayer / spec.gunMuzzleMs;
      const aimPt: Vec3 = {
        x: inp.playerPos.x + inp.playerVel.x * tof,
        y: inp.playerPos.y + inp.playerVel.y * tof,
        z: inp.playerPos.z + inp.playerVel.z * tof + 0.5 * G0 * tof * tof,
      };
      const aimDir = normalize(sub(aimPt, st.pos));
      const aimOffDeg = (Math.acos(clamp(fwd.x * aimDir.x + fwd.y * aimDir.y + fwd.z * aimDir.z, -1, 1)) * 180) / Math.PI;
      if (aimOffDeg <= 6.5 && st.gunBurstLeftS <= 0 && st.gunCooldownS <= 0) {
        st.gunBurstLeftS = 0.55;
        st.gunCooldownS = 1.6;
        out.gunBurstStarted = true;
      }
      if (st.gunBurstLeftS > 0 && aimOffDeg <= 9) {
        st.gunBurstLeftS -= dt;
        st.gunAccS += dt;
        const stepS = 0.065;
        while (st.gunAccS >= stepS && st.gunRoundsLeft > 0) {
          st.gunAccS -= stepS;
          st.gunRoundsLeft = Math.max(0, st.gunRoundsLeft - 2);
          const jitter = 0.012 / clamp(inp.skill, 0.75, 1.2);
          const s1 = Math.sin(st.pos.x * 13.7 + st.gunRoundsLeft * 3.1) * jitter;
          const s2 = Math.cos(st.pos.y * 17.3 + st.gunRoundsLeft * 5.7) * jitter;
          const shotDir = normalize({ x: aimDir.x + s1, y: aimDir.y + s2, z: aimDir.z + s1 * 0.5 });
          out.fireGunShells.push({
            pos: { x: st.pos.x + fwd.x * 3, y: st.pos.y + fwd.y * 3, z: st.pos.z + fwd.z * 3 - 0.6 },
            vel: {
              x: st.vel.x + shotDir.x * spec.gunMuzzleMs,
              y: st.vel.y + shotDir.y * spec.gunMuzzleMs,
              z: st.vel.z + shotDir.z * spec.gunMuzzleMs,
            },
          });
        }
      } else if (st.gunBurstLeftS > 0) {
        st.gunBurstLeftS = Math.max(0, st.gunBurstLeftS - dt);
      }
    }
  }

  return out;
}
