import { createAiAirframe, flyAiAirframe, type AiAirframe } from '../ai/airframe';
import { newContact, rememberedPosition, spotTimeS, stepContact, type Contact } from '../ai/senses';
import { stallSpeedMs } from '../ai/hands';
import type { AircraftSpec } from '../aircraft';
import { trailSightFactor } from '../contrails';
import type { RunwaySpec } from '../world';
import { atmosphere } from '../atmosphere';
import { attitudeFromEuler, bodyAxes } from '../attitude';
import { K_OPTICAL, K_RADAR, horizonDistanceM, lineOfSight, type LosTerrain } from '../sensors/lineOfSight';
import { chaffCorridorAttenuation, daylightVisualFactor, visualSizeFactor } from '../sensors/observe';
import { transmission, type AtmosphereField } from '../sensors/transmission';
import { jammingLossDb } from '../sensors/jamming';
import type { Decoy } from '../countermeasures';
import { DEG, G0, add, clamp, cross, dot, length, normalize, qRotate, qRotateInv, scale, sub, type Quat, type Vec3 } from '../vec';
import type { AirframeFx } from './airframeFx';
import type { NavalGciVector } from './navalRadar';
import { avoidSamThreatRings, type SamThreatZone } from './samSite';
import { aircraftHasRwr } from './aiCrewCm';
import type { AiWeaponAvailability } from './weaponDamage';
import { fighterStyle } from '../ai/doctrine';
import { awayFrom, dragNotBreak, hopelessChase, pursuit, reasonToLeave, targetWorth, threatens, type Leave, maskingPoint } from '../ai/decisions';
import type { WeaponSpec } from '../weapons';
import { computeAaDlz, missileTtgS } from './dlz';
import { EXPANSION_FIGHTER_IRSTS, EXPANSION_FIGHTER_RADARS } from './expansionSensors';

// Historically grounded 1986 Cold War Interceptor & Carrier-Defense Fighter AI (pure sim, deterministic):
//  - Yak-38M Forger-A (TAKR Kiev): subsonic M0.90, no radar, shipborne GCI only, 37 NM leash, 2x R-60M + 23mm.
//  - MiG-23MLD Flogger-K (Airhead supplying): Sapfir-23MLA-2 / N008 (weak look-down/ECM), 2x R-24R SARH + 2x R-60M, slash-and-extend.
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
  /**
   * Flat extra loss (dB) whenever the radar looks down (target below the nose or under 650 m AGL). refRangeM is the
   * published look-up figure; 1980s radars saw far less against a target below them, and this brings their look-down
   * range back to about the shorter figures the game used before the radar range review (2026-12-18).
   */
  lookDownExtraDb?: number;
  /**
   * Extra signal (dB) needed to TRACK (lock, and so launch a radar missile) over what is needed to see a target in search.
   * Published 1980s figures give track ranges about 0.66-0.75 of search ranges, i.e. about 5-7 dB. Omit = track as soon as seen.
   */
  trackSnrDb?: number;
  /**
   * Loss (dB) against a target in the rear hemisphere (flying away from the fighter), for radars that had a separate,
   * much shorter-ranged low-closing-speed tail-chase mode (the MiG-23's "MV" mode). Blended in from the beam to 60 deg off the tail.
   */
  tailAspectLossDb?: number;
  /** Track margin (dB) in that tail-chase mode, if it differs from trackSnrDb. */
  tailTrackSnrDb?: number;
  /** True for pulse-in-BSV / quasi-CW-in-look-down radars (e.g. Sapfir-23), where rear-aspect closing-rate loss only occurs when looking down into clutter. */
  tailLossLookDownOnly?: boolean;
  /** Extra multipath clutter attenuation (dB) against very-low-level (<120 m AGL) targets over rugged terrain/sea. */
  lowAltMultipathDb?: number;
  /** Zero-Doppler notch blind speed when looking down into surface clutter (m/s). */
  notchMs: number;
  /** Susceptibility to Western X-band ECM (Sky Shadow / ALQ-101) and built-in jammers: 1.0 = full dB loss, 0.7 = better ECCM. */
  ecmVulnScale: number;
  /**
   * Soviet GCI "Lazur" EMCON snap-on range (m): while vectored by GCI beyond this distance, the fighter keeps
   * its onboard radar OFF so NATO RWRs stay silent, snapping ON only for terminal lock & launch!
   * Omit or set 0 for barrier surveillance radars (MiG-31 Zaslon) that stay active continuously.
   */
  emconSnapRangeM?: number;
  /** Minimum look-down altitude AGL (m) below which surface multipath/clutter blinds this radar. */
  minAltM?: number;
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
  /** Minimum downward body-frame elevation (deg) before nose radome blocks IRST (e.g. -15 for OLS-29). */
  minElDeg?: number;
  /** Look-down ground thermal clutter range multiplier against dry low-level (<500 m AGL) targets (default 0.45). */
  lookDownClutterScale?: number;
}

export interface FighterCockpitViewSpec {
  /** Half-angle dead-six blind cone behind the tail where the pilot cannot visually spot an unannounced bounce (deg). */
  rearBlindHalfAngleDeg: number;
  /** Visual range multiplier off the beam/abeam (0.7 = cramped high-sill Flogger/Forger cockpit, 0.95 = bubble canopy). */
  sideLookFactor: number;
  /** Seconds of reaction delay when bounced silently (IR/gun) from inside the rear blind cone without GCI callout. */
  visualReactionDelayS: number;
  /** Body-frame downward elevation angle (deg) below which cockpit floor/fuselage/wings block vision (e.g. -22 deg). */
  bellyBlindDeg?: number;
  /** Look-down camouflage visual range multiplier against dry low-level (<600 m AGL) targets (default 0.26). */
  lookDownCamoFactor?: number;
  /** Multi-crew visual search acquisition dwell multiplier (1.0 single-seat, ~0.70 two-crew RIO/Nav). */
  crewVisualDwellScale?: number;
}

export interface FighterAiSpec {
  /** Airframe type id (e.g. 'mig-29', 'lightning-f6') for authentic per-aircraft RWR/sensor identity. */
  aircraftId?: string;
  /** Hard structural/operational G limit. */
  maxG: number;
  /** Maximum Mach number. */
  maxMach: number;
  /** Starting airborne fuel (kg). */
  startFuelKg: number;
  /** Reserve bingo fuel (kg) — forces RTB. */
  bingoFuelKg: number;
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
  /** Patrol (long-endurance cruise) speed as a Mach number. */
  patrolMach?: number;
  /** Mach number held while closing on a distant target: [low down, at height]. Full power only when close. */
  interceptMach?: [number, number];
  /** Onboard airborne intercept radar (null for radar-less Yak-38M). */
  radar?: FighterRadarSpec | null;
  /** Passive Infrared Search & Track (TP-23M, OLS-29, OEPS-27) — zero RWR emission! */
  irst?: FighterIrstSpec | null;
  /** Cockpit visibility & blind-six ergonomics (Constant Peg evaluations!). */
  cockpit?: FighterCockpitViewSpec;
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
  aircraftId: 'yak-38',
  maxG: 5.0,
  maxMach: 0.90,
  startFuelKg: 1950,
  bingoFuelKg: 550,
  gciAlertRadiusM: 140_000,      // 75 NM shipborne radar alert radius
  maxLeashM: 68_500,             // 37 NM hard tether from Kiev
  visualRangeM: 14_800,          // 8 NM visual pickup (no AI radar!)
  doctrine: 'carrier-cap',
  patrolAltM: 3500,
  patrolMach: 0.65,
  interceptMach: [0.8, 0.85],
  radar: null,
  irst: null,
  cockpit: { rearBlindHalfAngleDeg: 55, sideLookFactor: 0.70, visualReactionDelayS: 2.4, bellyBlindDeg: -17 },
  preferSternConversion: true,
  missiles: 2,
  missileWeaponId: 'r-60m',
  bvrMissiles: 0,
  gunRounds: 250,
  gunMuzzleMs: 715,
  gunDamagePoints: 34,
};

export const MIG23_FIGHTER_SPEC: FighterAiSpec = {
  aircraftId: 'mig-23mld',
  // Constant Peg (4477th TES) & post-1982 Soviet MiG-23MLD Flogger-K (izd. 23-18):
  // Blistering low-alt transonic acceleration, awful high-G energy bleed ("Looping Hog"), huge ±52° blind six,
  // Sapfir-23MLA-2 / N008 (narrow ±22° elevation, weak look-down/ECM, Lazur EMCON snap-on), TP-23M passive IRST,
  // 2x R-24R SARH + 2x R-60M mixed-salvo slash-and-extend (domestic 23-18s also cleared R-73 via AKVS + P-72-1D in 1984).
  maxG: 7.5,
  maxMach: 2.15,
  startFuelKg: 3500,
  bingoFuelKg: 850,
  gciAlertRadiusM: 165_000,
  maxLeashM: 115_000,
  visualRangeM: 14_500,
  doctrine: 'slash-intercept',
  patrolAltM: 5200,
  patrolMach: 0.75,
  interceptMach: [0.95, 1.4],
  radar: {
    name: 'Sapfir-23MLA-2 (N008)',
    rwrSymbol: '23',
    // Calibrated to N003/N008 MiG-23ML/MLD combat manuals (3 m² fighter & 10 m² Tu-16):
    // high-alt BSV search/track 53/38.8 km vs 3 m², 72/52.4 km vs 10 m²; BSV-dH look-down ~53.5/39.0 km vs 10 m²;
    // MLD N008 low-alt clutter ~24.5/17.9 km vs 10 m² bomber and ~18.2/13.2 km vs 3 m² at 200 m AGL over land;
    // rear-aspect MV/closing-rate loss applies only when looking down into clutter (`tailLossLookDownOnly: true`).
    refRangeM: 62_000,
    maxRangeM: 80_000,
    fovDeg: 52,
    elFovDeg: 22,
    lookDownClutterDb: 16.5,
    trackSnrDb: 5.5,
    tailAspectLossDb: 7.5,
    tailTrackSnrDb: 6.5,
    tailLossLookDownOnly: true,
    lowAltMultipathDb: 5.5,
    notchMs: 30,
    ecmVulnScale: 1.0,
    emconSnapRangeM: 22_000,
    minAltM: 35,
  },
  irst: {
    name: 'TP-23M IRST',
    rearRangeM: 20_000,
    frontRangeM: 6_500,
    reheatMult: 1.65,
    fovDeg: 30,
    minElDeg: -14,
    lookDownClutterScale: 0.40,
  },
  cockpit: { rearBlindHalfAngleDeg: 52, sideLookFactor: 0.72, visualReactionDelayS: 2.2, bellyBlindDeg: -16 },
  mixedSalvoDoctrine: true,
  preferSternConversion: true,
  missiles: 2,
  missileWeaponId: 'r-60m',
  bvrMissiles: 2,
  bvrWeaponId: 'r-24r',
  bvrMinRangeM: 5_000,
  bvrMaxRangeM: 28_000,
  gunRounds: 200,
  gunMuzzleMs: 715,
  gunDamagePoints: 34,
};

export const MIG29_FIGHTER_SPEC: FighterAiSpec = {
  aircraftId: 'mig-29',
  // Real-world 1986 MiG-29 (9.12) Fulcrum-A: short-legged point defense (~110 km leash), Lazur GCI radar-off ambush,
  // OLS-29 passive IRST + laser rangefinder (zero RWR warning!), N019 Rubin snaps on inside 26 km,
  // 2x R-27R SARH + 2x R-73 all-aspect IR mixed-pair salvo + 30mm GSh-30-1.
  maxG: 7.8,
  maxMach: 1.75,
  startFuelKg: 3300,
  bingoFuelKg: 850,
  gciAlertRadiusM: 175_000,
  maxLeashM: 110_000,
  visualRangeM: 16_000,
  doctrine: 'point-defense',
  patrolAltM: 5000,
  patrolMach: 0.72,
  interceptMach: [0.95, 1.4],
  radar: {
    name: 'N019 Rubin (Slot Back)',
    rwrSymbol: '29',
    refRangeM: 66_000,
    maxRangeM: 110_000,
    fovDeg: 60,
    elFovDeg: 28,
    lookDownClutterDb: 17.7, // low-level look-down range over land kept where it was before the 2026-12 range review
    trackSnrDb: 6.0,
    tailAspectLossDb: 8.0,
    lowAltMultipathDb: 6.5,
    notchMs: 26,
    ecmVulnScale: 0.9,
    emconSnapRangeM: 26_000,
    minAltM: 18,
  },
  irst: {
    name: 'OLS-29 IRST',
    rearRangeM: 18_000,
    frontRangeM: 7_500,
    reheatMult: 1.75,
    fovDeg: 45,
    minElDeg: -15,
  },
  cockpit: { rearBlindHalfAngleDeg: 28, sideLookFactor: 0.90, visualReactionDelayS: 1.3, bellyBlindDeg: -22 },
  mixedSalvoDoctrine: true,
  preferSternConversion: true,
  missiles: 4,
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
  aircraftId: 'su-27s',
  // Real-world 1986 Su-27S Flanker-B: long-range sweep interceptor (huge 6,800 kg combat fuel, 175 km leash),
  // N001 Mech radar + OEPS-27 passive IRST, 2x R-27R SARH + 2x R-73 IR mixed salvo + 30mm GSh-30-1.
  maxG: 7.8,
  maxMach: 1.85,
  startFuelKg: 6800,
  bingoFuelKg: 1300,
  gciAlertRadiusM: 200_000,
  maxLeashM: 175_000,
  visualRangeM: 17_000,
  doctrine: 'sweep-intercept',
  patrolAltM: 6500,
  patrolMach: 0.75,
  interceptMach: [0.95, 1.4],
  radar: {
    name: 'N001 Mech (Slot Back II)',
    rwrSymbol: '27',
    refRangeM: 72_000,
    maxRangeM: 150_000,
    fovDeg: 60,
    elFovDeg: 32,
    lookDownClutterDb: 14.3, // low-level look-down range over land kept where it was before the 2026-12 range review
    trackSnrDb: 6.0,
    tailAspectLossDb: 7.0,
    lowAltMultipathDb: 5.5,
    notchMs: 25,
    ecmVulnScale: 0.85,
    emconSnapRangeM: 32_000,
    minAltM: 18,
  },
  irst: {
    name: 'OEPS-27 IRST',
    rearRangeM: 50_000,
    frontRangeM: 12_000,
    reheatMult: 1.9,
    fovDeg: 55,
    minElDeg: -15,
  },
  cockpit: { rearBlindHalfAngleDeg: 24, sideLookFactor: 0.95, visualReactionDelayS: 1.1, bellyBlindDeg: -22 },
  mixedSalvoDoctrine: true,
  preferSternConversion: true,
  missiles: 4,
  missileWeaponId: 'r-73',
  bvrMissiles: 4,
  bvrWeaponId: 'r-27r',
  bvrMinRangeM: 6_000,
  bvrMaxRangeM: 30_000,
  gunRounds: 150,
  gunMuzzleMs: 860,
  gunDamagePoints: 62,
};

export const MIG31_FIGHTER_SPEC: FighterAiSpec = {
  aircraftId: 'mig-31',
  // Real-world 1986 MiG-31 Foxhound (only if Akureyri BIAR falls): Mach 2.65 high-altitude barrier interceptor,
  // RP-31 Zaslon PESA radar (stays active & relays 10-track APD-518 mini-GCI to fighters below!) + 8TP passive IRST,
  // 4x R-33 SARH + 4x R-60M IR self-defense, heavy blind-six cockpit, NEVER turns into a close-in dogfight!
  maxG: 5.0,
  maxMach: 2.65,
  startFuelKg: 12_500,
  bingoFuelKg: 2_600,
  gciAlertRadiusM: 240_000,
  maxLeashM: 220_000,
  visualRangeM: 16_000,
  doctrine: 'bvr-barrier',
  patrolAltM: 12_000,
  patrolMach: 0.85,
  interceptMach: [1.2, 2.35],
  radar: {
    name: 'RP-31 Zaslon PESA',
    rwrSymbol: '31',
    refRangeM: 140_000,
    maxRangeM: 200_000,
    fovDeg: 70,
    elFovDeg: 45,
    lookDownClutterDb: 15.5, // low-level look-down range over land kept where it was before the 2026-12 range review
    trackSnrDb: 5.5,
    tailAspectLossDb: 6.0,
    lowAltMultipathDb: 4.5,
    notchMs: 22,
    ecmVulnScale: 0.7,
    emconSnapRangeM: 0, // Airborne barrier surveillance radar stays active!
    minAltM: 18,
  },
  irst: { ...EXPANSION_FIGHTER_IRSTS['8tp']! },
  cockpit: { rearBlindHalfAngleDeg: 45, sideLookFactor: 0.75, visualReactionDelayS: 1.8, bellyBlindDeg: -16 },
  missiles: 4,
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
  aircraftId: 'lightning-f6',
  // Authentic BAC Lightning F.6 (twin Avon 302R reheated: 145.5 kN SL, 44.08 m2 60-deg notched delta, 6.5 G limit, Mach 2.05)
  // Built for high-speed QRA intercept & boom-and-zoom escort: dives from high cover onto Soviet blind-six,
  // fires Red Top / AIM-9L + twin 30mm ADENs, extends supersonically, and RTBs promptly at bingo fuel!
  maxG: 6.5,
  maxMach: 2.05,
  startFuelKg: 4200,
  bingoFuelKg: 1150,
  gciAlertRadiusM: 185_000,
  maxLeashM: 140_000,
  visualRangeM: 18_500,
  doctrine: 'escort-bnz',
  patrolAltM: 7500,
  patrolMach: 0.85,
  interceptMach: [0.95, 1.4],
  radar: {
    name: 'AI.23B Airpass',
    rwrSymbol: 'AI',
    refRangeM: 28_000,
    maxRangeM: 45_000,
    fovDeg: 45,
    elFovDeg: 25,
    lookDownClutterDb: 21.1, // low-level look-down range over land kept where it was before the 2026-12 range review
    trackSnrDb: 6.2,
    lowAltMultipathDb: 11.0,
    notchMs: 35,
    ecmVulnScale: 1.0,
    minAltM: 55,
  },
  irst: null,
  cockpit: { rearBlindHalfAngleDeg: 32, sideLookFactor: 0.88, visualReactionDelayS: 0.9, bellyBlindDeg: -17 },
  missiles: 2,
  missileWeaponId: 'red-top',
  bvrMissiles: 0,
  gunRounds: 240, // twin 30mm ADEN Mk.4
  gunMuzzleMs: 790,
  gunDamagePoints: 68,
};

export const F15C_FIGHTER_SPEC: FighterAiSpec = {
  aircraftId: 'f-15c',
  // 1986 USAF 57th FIS F-15C Eagle (Keflavik): AN/APG-63 true digital look-down/shoot-down pulse-Doppler radar,
  // 360-deg bubble canopy (-24 deg belly limit, ±22 deg blind six), 4x Skyflash/AIM-7F class + 4x AIM-9L + 20mm M61.
  maxG: 8.5,
  maxMach: 2.25,
  startFuelKg: 5800,
  bingoFuelKg: 1300,
  gciAlertRadiusM: 220_000,
  maxLeashM: 190_000,
  visualRangeM: 18_000,
  doctrine: 'sweep-intercept',
  patrolAltM: 7600,
  patrolMach: 0.75,
  interceptMach: [0.95, 1.4],
  radar: {
    name: 'AN/APG-63',
    rwrSymbol: '15',
    refRangeM: 100_000,
    maxRangeM: 160_000,
    fovDeg: 60,
    elFovDeg: 55,
    lookDownClutterDb: 6.3, // low-level look-down range over land kept where it was before the 2026-12 range review
    trackSnrDb: 3.9,
    tailAspectLossDb: 4.0,
    lowAltMultipathDb: 2.5,
    notchMs: 18,
    ecmVulnScale: 0.65,
    minAltM: 18,
  },
  irst: null,
  cockpit: { rearBlindHalfAngleDeg: 22, sideLookFactor: 0.96, visualReactionDelayS: 0.8, bellyBlindDeg: -24 },
  missiles: 4,
  missileWeaponId: 'aim-9l',
  bvrMissiles: 4,
  bvrWeaponId: 'aim-7m',
  bvrMinRangeM: 7_000,
  bvrMaxRangeM: 42_000,
  gunRounds: 940,
  gunMuzzleMs: 1050,
  gunDamagePoints: 40,
};

export const F4J_FIGHTER_SPEC: FighterAiSpec = {
  aircraftId: 'f-4j',
  // 1986 USMC VMFA-232 F-4J Phantom II: AN/AWG-10 analog PD radar + Pilot/RIO two-crew scan (0.72 dwell scale),
  // 4x Skyflash/AIM-7 class + 4x AIM-9L + 20mm podded gun.
  maxG: 6.8,
  maxMach: 1.95,
  startFuelKg: 5500,
  bingoFuelKg: 1250,
  gciAlertRadiusM: 190_000,
  maxLeashM: 155_000,
  visualRangeM: 16_500,
  doctrine: 'slash-intercept',
  patrolAltM: 6000,
  patrolMach: 0.75,
  interceptMach: [0.92, 1.3],
  radar: {
    name: 'AN/AWG-10',
    rwrSymbol: 'F4',
    refRangeM: 70_000,
    maxRangeM: 110_000,
    fovDeg: 55,
    elFovDeg: 32,
    lookDownClutterDb: 16.0, // low-level look-down range over land kept where it was before the 2026-12 range review
    trackSnrDb: 5.0,
    tailAspectLossDb: 6.0,
    lowAltMultipathDb: 6.0,
    notchMs: 26,
    ecmVulnScale: 0.88,
    minAltM: 18,
  },
  irst: null,
  cockpit: { rearBlindHalfAngleDeg: 38, sideLookFactor: 0.82, visualReactionDelayS: 1.1, bellyBlindDeg: -18, crewVisualDwellScale: 0.72 },
  missiles: 4,
  missileWeaponId: 'aim-9l',
  bvrMissiles: 4,
  bvrWeaponId: 'skyflash',
  bvrMinRangeM: 5_500,
  bvrMaxRangeM: 28_000,
  gunRounds: 600,
  gunMuzzleMs: 1030,
  gunDamagePoints: 38,
};

export const SEA_HARRIER_FIGHTER_SPEC: FighterAiSpec = {
  aircraftId: 'sea-harrier',
  // 1986 RN Sea Harrier FRS.1: Ferranti Blue Fox non-PD monopulse radar (heavy land/sea clutter loss),
  // raised bubble canopy (-23 deg belly view), 2x AIM-9L + twin 30mm ADEN.
  maxG: 6.5,
  maxMach: 0.96,
  startFuelKg: 2200,
  bingoFuelKg: 600,
  gciAlertRadiusM: 150_000,
  maxLeashM: 95_000,
  visualRangeM: 17_000,
  doctrine: 'carrier-cap',
  patrolAltM: 4200,
  patrolMach: 0.7,
  interceptMach: [0.85, 0.9],
  radar: {
    name: 'Ferranti Blue Fox',
    rwrSymbol: 'SH',
    refRangeM: 35_000,
    maxRangeM: 55_000,
    fovDeg: 55,
    elFovDeg: 28,
    lookDownClutterDb: 19.0, // low-level look-down range over land kept where it was before the 2026-12 range review
    trackSnrDb: 6.0,
    lowAltMultipathDb: 8.5,
    notchMs: 32,
    ecmVulnScale: 0.95,
    minAltM: 45,
  },
  irst: null,
  cockpit: { rearBlindHalfAngleDeg: 28, sideLookFactor: 0.92, visualReactionDelayS: 1.0, bellyBlindDeg: -23 },
  missiles: 2,
  missileWeaponId: 'aim-9l',
  bvrMissiles: 0,
  gunRounds: 260,
  gunMuzzleMs: 790,
  gunDamagePoints: 68,
};

export const MIG25PD_FIGHTER_SPEC: FighterAiSpec = {
  aircraftId: 'mig-25pd',
  maxG: 4.5,
  maxMach: 2.35,
  startFuelKg: 11_500,
  bingoFuelKg: 2_200,
  gciAlertRadiusM: 220_000,
  maxLeashM: 195_000,
  visualRangeM: 15_000,
  doctrine: 'slash-intercept',
  patrolAltM: 11_500,
  patrolMach: 0.85,
  interceptMach: [1.15, 2.25],
  radar: { ...EXPANSION_FIGHTER_RADARS['sapfir-25']!, emconSnapRangeM: 42_000 },
  irst: { ...EXPANSION_FIGHTER_IRSTS['tp-23m']! },
  cockpit: { rearBlindHalfAngleDeg: 44, sideLookFactor: 0.76, visualReactionDelayS: 1.7, bellyBlindDeg: -16 },
  preferSternConversion: true,
  missiles: 4,
  missileWeaponId: 'r-60m',
  bvrMissiles: 2,
  bvrWeaponId: 'r-24r',
  bvrMinRangeM: 8_000,
  bvrMaxRangeM: 38_000,
  gunRounds: 0,
  gunMuzzleMs: 860,
  gunDamagePoints: 0,
};

export const MIG21BIS_FIGHTER_SPEC: FighterAiSpec = {
  aircraftId: 'mig-21bis',
  maxG: 8.0,
  maxMach: 2.05,
  startFuelKg: 2_265,
  bingoFuelKg: 520,
  gciAlertRadiusM: 110_000,
  maxLeashM: 75_000,
  visualRangeM: 14_500,
  doctrine: 'point-defense',
  patrolAltM: 5_000,
  patrolMach: 0.74,
  interceptMach: [0.95, 1.45],
  radar: { ...EXPANSION_FIGHTER_RADARS['rp-22sm']!, emconSnapRangeM: 22_000 },
  irst: null,
  cockpit: { rearBlindHalfAngleDeg: 42, sideLookFactor: 0.78, visualReactionDelayS: 1.5, bellyBlindDeg: -18 },
  preferSternConversion: true,
  missiles: 4,
  missileWeaponId: 'r-60m',
  bvrMissiles: 0,
  gunRounds: 200,
  gunMuzzleMs: 715,
  gunDamagePoints: 34,
};

export const F16A_FIGHTER_SPEC: FighterAiSpec = {
  aircraftId: 'f-16a',
  maxG: 9.0,
  maxMach: 2.0,
  startFuelKg: 3_160,
  bingoFuelKg: 680,
  gciAlertRadiusM: 185_000,
  maxLeashM: 140_000,
  visualRangeM: 20_000,
  doctrine: 'sweep-intercept',
  patrolAltM: 7_000,
  patrolMach: 0.78,
  interceptMach: [0.95, 1.45],
  radar: { ...EXPANSION_FIGHTER_RADARS['apg-66']! },
  irst: null,
  cockpit: { rearBlindHalfAngleDeg: 18, sideLookFactor: 1.0, visualReactionDelayS: 0.9, bellyBlindDeg: -28 },
  missiles: 4,
  missileWeaponId: 'aim-9l',
  bvrMissiles: 0,
  gunRounds: 511,
  gunMuzzleMs: 1030,
  gunDamagePoints: 42,
};

export const JA37_FIGHTER_SPEC: FighterAiSpec = {
  aircraftId: 'ja-37',
  maxG: 7.5,
  maxMach: 2.0,
  startFuelKg: 4_300,
  bingoFuelKg: 950,
  gciAlertRadiusM: 190_000,
  maxLeashM: 150_000,
  visualRangeM: 18_500,
  doctrine: 'slash-intercept',
  patrolAltM: 8_000,
  patrolMach: 0.80,
  interceptMach: [0.98, 1.55],
  radar: { ...EXPANSION_FIGHTER_RADARS['ps-46a']! },
  irst: null,
  cockpit: { rearBlindHalfAngleDeg: 28, sideLookFactor: 0.92, visualReactionDelayS: 1.0, bellyBlindDeg: -21 },
  missiles: 2,
  missileWeaponId: 'aim-9l',
  bvrMissiles: 2,
  bvrWeaponId: 'skyflash',
  bvrMinRangeM: 5_000,
  bvrMaxRangeM: 30_000,
  gunRounds: 150,
  gunMuzzleMs: 1050,
  gunDamagePoints: 65,
};

export const F14A_FIGHTER_SPEC: FighterAiSpec = {
  aircraftId: 'f-14a',
  maxG: 7.5,
  maxMach: 2.34,
  startFuelKg: 7_348,
  bingoFuelKg: 1_550,
  gciAlertRadiusM: 250_000,
  maxLeashM: 220_000,
  visualRangeM: 19_500,
  doctrine: 'bvr-barrier',
  patrolAltM: 9_500,
  patrolMach: 0.80,
  interceptMach: [1.0, 1.75],
  radar: { ...EXPANSION_FIGHTER_RADARS['awg-9']! },
  irst: null,
  cockpit: { rearBlindHalfAngleDeg: 24, sideLookFactor: 0.96, visualReactionDelayS: 0.95, bellyBlindDeg: -24, crewVisualDwellScale: 0.7 },
  missiles: 4,
  missileWeaponId: 'aim-9l',
  bvrMissiles: 4,
  bvrWeaponId: 'aim-7m',
  bvrMinRangeM: 6_500,
  bvrMaxRangeM: 46_000,
  gunRounds: 675,
  gunMuzzleMs: 1030,
  gunDamagePoints: 42,
};

const fighterAiRegistry = new Map<string, FighterAiSpec>([
  ['yak-38', YAK38_FIGHTER_SPEC],
  ['mig-21bis', MIG21BIS_FIGHTER_SPEC],
  ['mig-23mld', MIG23_FIGHTER_SPEC],
  ['mig-25pd', MIG25PD_FIGHTER_SPEC],
  ['mig-29', MIG29_FIGHTER_SPEC],
  ['su-27s', SU27_FIGHTER_SPEC],
  ['mig-31', MIG31_FIGHTER_SPEC],
  ['lightning-f6', LIGHTNING_F6_FIGHTER_SPEC],
  ['f-15c', F15C_FIGHTER_SPEC],
  ['f-16a', F16A_FIGHTER_SPEC],
  ['ja-37', JA37_FIGHTER_SPEC],
  ['f-14a', F14A_FIGHTER_SPEC],
  ['f-4j', F4J_FIGHTER_SPEC],
  ['sea-harrier', SEA_HARRIER_FIGHTER_SPEC],
]);

/** Register or override a fighter AI specification (used by theater expansion packs). */
export function registerFighterAiSpec(spec: FighterAiSpec): void {
  if (!spec.aircraftId) return;
  fighterAiRegistry.set(spec.aircraftId, spec);
}

export function fighterAiSpecFor(aircraftId: string): FighterAiSpec | null {
  return fighterAiRegistry.get(aircraftId) ?? null;
}

export function fighterUpFromState(st: { headingRad: number; pitchRad: number; bankRad: number }): Vec3 {
  const { d } = bodyAxes(attitudeFromEuler(st.headingRad, st.pitchRad, st.bankRad));
  return { x: -d.x, y: -d.y, z: -d.z };
}

function levelUpFromFwd(fwd: Vec3): Vec3 {
  const horiz = Math.hypot(fwd.x, fwd.y);
  if (horiz <= 1e-5) return { x: 0, y: 1, z: 0 };
  const r0: Vec3 = { x: fwd.y / horiz, y: -fwd.x / horiz, z: 0 };
  const d0 = cross(fwd, r0);
  return { x: -d0.x, y: -d0.y, z: -d0.z };
}

export interface FighterRadarCheck {
  /** Seen in search (shown to the AI as a contact). */
  detected: boolean;
  /** Strong enough to track (lock and guide a radar missile); never true unless detected. */
  tracked: boolean;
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
    jammers?: ReadonlyArray<{ id: string; pos: Vec3; powerDb: number }>;
    los: LosTerrain | null;
    groundAt: (x: number, y: number) => number;
    air?: AtmosphereField | null;
    decoys?: ReadonlyArray<Decoy>;
    fighterQ?: Quat;
  },
): FighterRadarCheck {
  const to = sub(targetPos, fighterPos);
  const R = length(to);
  if (R < 250 || R > radar.maxRangeM) {
    return { detected: false, tracked: false, rangeM: R, offNoseDeg: 180, snr: 0, lookDown: false, blockedBy: 'range' };
  }
  const dir = { x: to.x / R, y: to.y / R, z: to.z / R };
  const cosOff = clamp(dot(fighterFwd, dir), -1, 1);
  const offNoseDeg = Math.acos(cosOff) / DEG;
  if (offNoseDeg > radar.fovDeg) {
    return { detected: false, tracked: false, rangeM: R, offNoseDeg, snr: 0, lookDown: false, blockedBy: 'cone' };
  }
  // Vertical elevation bar limit (1980s Soviet radars like Sapfir-23MLA had narrow ±22° elevation arcs!)
  let relElDeg: number;
  if (opts.fighterQ) {
    const bodyDir = qRotateInv(opts.fighterQ, dir);
    relElDeg = Math.abs(Math.atan2(-bodyDir.z, Math.hypot(bodyDir.x, bodyDir.y)) / DEG);
  } else {
    const fighterPitchDeg = Math.asin(clamp(fighterFwd.z, -1, 1)) / DEG;
    const targetElevDeg = Math.asin(clamp(dir.z, -1, 1)) / DEG;
    relElDeg = Math.abs(targetElevDeg - fighterPitchDeg);
  }
  if (radar.elFovDeg !== undefined && relElDeg > radar.elFovDeg) {
    return { detected: false, tracked: false, rangeM: R, offNoseDeg, snr: 0, lookDown: false, blockedBy: 'cone' };
  }

  const horiz = Math.hypot(to.x, to.y);
  if (horiz > horizonDistanceM(Math.max(0, fighterPos.z), Math.max(0, targetPos.z), K_RADAR)) {
    return { detected: false, tracked: false, rangeM: R, offNoseDeg, snr: 0, lookDown: false, blockedBy: 'horizon' };
  }
  if (opts.los && !lineOfSight(opts.los, fighterPos, targetPos, { k: K_RADAR }).clear) {
    return { detected: false, tracked: false, rangeM: R, offNoseDeg, snr: 0, lookDown: false, blockedBy: 'terrain' };
  }

  const targetGround = Math.max(0, opts.los ? opts.los.heightAt(targetPos.x, targetPos.y) : opts.groundAt(targetPos.x, targetPos.y));
  const targetAgl = Math.max(0, targetPos.z - targetGround);
  const elevDeg = Math.asin(clamp(dir.z, -1, 1)) / DEG;
  const lookDown = elevDeg < -1.0 || targetAgl < 650;
  if (lookDown && radar.minAltM !== undefined && targetAgl < radar.minAltM) {
    return { detected: false, tracked: false, rangeM: R, offNoseDeg, snr: 0, lookDown, blockedBy: 'clutter' };
  }

  // Base radar equation normalized to a ~5 m² strike/fighter target at refRangeM
  const rcsScale = Math.max(0.25, (opts.targetRcsM2 ?? 5.5) / 5.5);
  const rr = R / radar.refRangeM;
  let snr = rcsScale / Math.max(rr * rr * rr * rr, 1e-9);
  if (opts.air) {
    const trans = transmission(opts.air, fighterPos, targetPos, 'radar-x');
    snr *= trans.t * trans.t;
  }
  if (opts.decoys && opts.decoys.length > 0) {
    const corridor = chaffCorridorAttenuation(fighterPos, targetPos, opts.decoys, radar.ecmVulnScale);
    if (corridor.snrScale < 1) snr *= corridor.snrScale;
  }

  // Tail-chase mode: a target flying away from the fighter (rear hemisphere) is seen closer in when clutter-limited.
  // Pulse-in-BSV radars (e.g. Sapfir-23) only suffer this closing-rate loss when looking down into surface clutter.
  const tSpeed = length(targetVel);
  const awayCos = tSpeed > 1 ? -dot(targetVel, dir) / tSpeed : 0; // 1 = flying straight at the fighter, -1 = straight away
  const applyTailLoss = Boolean(radar.tailAspectLossDb) && (!radar.tailLossLookDownOnly || lookDown);
  const tailFrac = applyTailLoss ? clamp(-awayCos / 0.5, 0, 1) : 0;
  if (tailFrac > 0) snr *= 10 ** (-(radar.tailAspectLossDb! * tailFrac) / 10);

  // Real 1980s look-down clutter + very-low-level multipath degradation (worse over rugged land & sea skimmers!)
  if (lookDown) {
    const overLand = targetGround > 2;
    const aglSeverity = clamp(1 - targetAgl / 750, 0.25, 1.0);
    const landBonus = overLand ? 1.25 : 0.85;
    const clutterDb = radar.lookDownClutterDb * aglSeverity * landBonus + (radar.lookDownExtraDb ?? 0);
    const multipathDb = targetAgl < 350 ? (radar.lowAltMultipathDb ?? 6.0) * clamp((350 - targetAgl) / 230, 0, 1) : 0;
    snr *= 10 ** (-(clutterDb + multipathDb) / 10);

    // Zero-Doppler MTI/PD notch when target beams perpendicular to the interceptor's radar line
    const targetSpeed = length(targetVel);
    const radialVel = Math.abs(dot(sub(targetVel, fighterVel), dir));
    // Note: ground-clutter notch happens when target's absolute radial velocity wrt radar approaches 0 (beaming!)
    const targetRadialToFighter = Math.abs(dot(targetVel, dir));
    if (targetSpeed > 40 && (targetRadialToFighter < radar.notchMs || radialVel < radar.notchMs * 0.55)) {
      return { detected: false, tracked: false, rangeM: R, offNoseDeg, snr: 0, lookDown, blockedBy: 'notch' };
    }
  }

  // The target's own jammer, and standoff barrage jammers (Tu-16K Badger-H)
  const jamDb = jammingLossDb(opts.targetEcmDb, targetPos, targetVel, fighterPos, radar.ecmVulnScale);
  if (jamDb > 0) snr *= 10 ** (-jamDb / 10);
  if (opts.jammers && opts.jammers.length > 0) {
    const jamCos = Math.cos(18 * DEG);
    for (const jm of opts.jammers) {
      const jv = sub(jm.pos, fighterPos);
      const jDist = length(jv);
      if (jDist < 500 || jDist > 160_000) continue;
      if (opts.los && !lineOfSight(opts.los, fighterPos, jm.pos, { k: K_RADAR }).clear) continue;
      if (dot(dir, scale(jv, 1 / jDist)) >= jamCos) {
        snr *= 10 ** (-(jm.powerDb * radar.ecmVulnScale) / 10);
      }
    }
  }

  const detected = snr >= 1.0;
  const trackDb = (radar.trackSnrDb ?? 0) + tailFrac * ((radar.tailTrackSnrDb ?? radar.trackSnrDb ?? 0) - (radar.trackSnrDb ?? 0));
  const tracked = detected && snr >= 10 ** (trackDb / 10);
  return {
    detected,
    tracked,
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
  blockedBy: 'cone' | 'nose-mask' | 'range' | 'terrain' | 'weather' | null;
}

/**
 * Evaluate passive Soviet IRST (TP-23M on MiG-23MLD, OLS-29 on MiG-29, OEPS-27 on Su-27S).
 * Emits ZERO RF energy (invisible on NATO RWRs!), scales strongly with rear-aspect tailpipe view
 * and target afterburner reheat, is masked downward below the nose radome (`minElDeg`), and
 * suffers look-down thermal clutter against cold low-level jets!
 */
export function evaluateFighterIrst(
  irst: FighterIrstSpec,
  fighterPos: Vec3,
  fighterFwd: Vec3,
  targetPos: Vec3,
  targetVel: Vec3,
  opts: {
    fighterUp?: Vec3;
    targetInReheat?: boolean;
    targetIrScale?: number;
    visibilityFrac?: number;
    los: LosTerrain | null;
    groundAt?: (x: number, y: number) => number;
    air?: AtmosphereField | null;
    sunDir?: Vec3;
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
  const up = opts.fighterUp ?? levelUpFromFwd(fighterFwd);
  const bodyElDeg = Math.asin(clamp(dot(dir, up), -1, 1)) / DEG;
  if (bodyElDeg < (irst.minElDeg ?? -15)) {
    return { detected: false, rangeM: R, offNoseDeg, blockedBy: 'nose-mask' };
  }
  if (opts.los && !lineOfSight(opts.los, fighterPos, targetPos, { k: K_OPTICAL }).clear) {
    return { detected: false, rangeM: R, offNoseDeg, blockedBy: 'terrain' };
  }
  const vis = clamp(opts.visibilityFrac ?? 1.0, 0.15, 1.0);
  const tSpd = length(targetVel);
  const tFwd = tSpd > 1 ? { x: targetVel.x / tSpd, y: targetVel.y / tSpd, z: targetVel.z / tSpd } : { x: 1, y: 0, z: 0 };
  // tailDot = +1 when looking directly up the target's tailpipe, -1 when head-on
  const tailDot = clamp(dot(dir, tFwd), -1, 1);
  const rearFrac = (tailDot + 1) * 0.5;
  const baseRange = irst.frontRangeM + (irst.rearRangeM - irst.frontRangeM) * rearFrac;

  const worldElDeg = Math.asin(clamp(dir.z, -1, 1)) / DEG;
  const targetGround = Math.max(0, opts.los ? opts.los.heightAt(targetPos.x, targetPos.y) : (opts.groundAt ? opts.groundAt(targetPos.x, targetPos.y) : 0));
  const targetAgl = Math.max(0, targetPos.z - targetGround);
  let lookDownThermalScale = 1.0;
  if (worldElDeg < -5.0 && targetAgl < 700) {
    const lowFrac = clamp((700 - targetAgl) / 350, 0, 1);
    const baseClutter = irst.lookDownClutterScale ?? 0.45;
    const effClutter = opts.targetInReheat ? Math.min(0.85, baseClutter * 1.45) : baseClutter;
    lookDownThermalScale = 1 - (1 - effClutter) * lowFrac;
  }

  let cloudBgScale = 1.0;
  if (opts.air) {
    let cloudPresent = opts.air.cloudExtinctionAt(targetPos.x, targetPos.y, targetPos.z) > 0;
    if (!cloudPresent && worldElDeg >= -5.0) {
      for (const band of opts.air.cloudBands()) {
        if (targetPos.z >= band.baseM - 1500 && targetPos.z <= band.topM + 1500) {
          const midZ = 0.5 * (band.baseM + band.topM);
          if (opts.air.cloudExtinctionAt(targetPos.x, targetPos.y, midZ) > 0) {
            cloudPresent = true;
            break;
          }
        }
      }
    }
    if (cloudPresent) {
      const sunlitCumulus = (opts.sunDir?.z ?? 0) > 0.15 && worldElDeg >= -5.0;
      cloudBgScale = sunlitCumulus ? 0.35 : 0.57;
    }
  }

  const irScale = clamp(opts.targetIrScale ?? 1.0, 0.65, 1.65);
  const maxR = baseRange * (opts.targetInReheat ? irst.reheatMult : 1.0) * vis * lookDownThermalScale * irScale * cloudBgScale;
  if (R > maxR) {
    return { detected: false, rangeM: R, offNoseDeg, blockedBy: vis < 0.7 ? 'weather' : 'range' };
  }
  return { detected: true, rangeM: R, offNoseDeg, blockedBy: null };
}

export interface FighterVisualCheck {
  detected: boolean;
  rangeM: number;
  maxRangeM: number;
  offNoseDeg: number;
  bodyElDeg: number;
  lookDownCamo: boolean;
  blockedBy: 'range' | 'horizon' | 'terrain' | 'rear-blind' | 'belly-blind' | 'weather' | 'glare' | null;
}

export { daylightVisualFactor, visualSizeFactor };

/**
 * Evaluate cockpit Mark-1 eyeball acquisition with fuselage belly blind zone (`bellyBlindDeg`),
 * rear headrest blind-six cone (`rearBlindHalfAngleDeg`), side-look cockpit sill penalty,
 * look-down ground/sea camouflage scaling (`lookDownCamoFactor`), daylight/twilight curve,
 * target presented size, high-altitude contrails, sun glare, optical horizon, and terrain LOS.
 */
export function evaluateFighterVisual(
  spec: FighterAiSpec,
  fighterPos: Vec3,
  fighterFwd: Vec3,
  targetPos: Vec3,
  opts: {
    fighterUp?: Vec3;
    targetInReheat?: boolean;
    targetVisualAreaM2?: number;
    sunDir?: Vec3;
    visibilityFrac?: number;
    /** How plainly the target's condensation trail shows it, 0..1 (contrails.ts). */
    contrail?: number;
    los: LosTerrain | null;
    groundAt?: (x: number, y: number) => number;
  },
): FighterVisualCheck {
  const to = sub(targetPos, fighterPos);
  const R = length(to);
  if (R < 1) {
    return { detected: true, rangeM: R, maxRangeM: spec.visualRangeM, offNoseDeg: 0, bodyElDeg: 0, lookDownCamo: false, blockedBy: null };
  }
  const dir = { x: to.x / R, y: to.y / R, z: to.z / R };
  const offNoseDeg = Math.acos(clamp(dot(fighterFwd, dir), -1, 1)) / DEG;
  const up = opts.fighterUp ?? levelUpFromFwd(fighterFwd);
  const bodyElDeg = Math.asin(clamp(dot(dir, up), -1, 1)) / DEG;
  const cockpit = spec.cockpit;
  const bellyLimDeg = cockpit?.bellyBlindDeg ?? -20;

  if (bodyElDeg < bellyLimDeg) {
    return { detected: false, rangeM: R, maxRangeM: 0, offNoseDeg, bodyElDeg, lookDownCamo: false, blockedBy: 'belly-blind' };
  }
  if (cockpit && R >= 450 && isInCockpitBlindSix(fighterPos, fighterFwd, targetPos, cockpit.rearBlindHalfAngleDeg)) {
    return { detected: false, rangeM: R, maxRangeM: 0, offNoseDeg, bodyElDeg, lookDownCamo: false, blockedBy: 'rear-blind' };
  }

  const horiz = Math.hypot(to.x, to.y);
  if (horiz > horizonDistanceM(Math.max(0, fighterPos.z), Math.max(0, targetPos.z), K_OPTICAL)) {
    return { detected: false, rangeM: R, maxRangeM: 0, offNoseDeg, bodyElDeg, lookDownCamo: false, blockedBy: 'horizon' };
  }

  const targetGround = Math.max(0, opts.los ? opts.los.heightAt(targetPos.x, targetPos.y) : (opts.groundAt ? opts.groundAt(targetPos.x, targetPos.y) : 0));
  const targetAgl = Math.max(0, targetPos.z - targetGround);
  const worldElDeg = Math.asin(clamp(dir.z, -1, 1)) / DEG;
  const lookDownCamo = worldElDeg < -4.0 && targetAgl < 1_200;
  let camoScale = 1.0;
  if (lookDownCamo) {
    const lowFrac = clamp((1_200 - targetAgl) / 600, 0, 1);
    const camoBase = cockpit?.lookDownCamoFactor ?? 0.26;
    camoScale = 1 - (1 - camoBase) * lowFrac;
    if (opts.targetInReheat) camoScale = Math.min(0.85, camoScale * 1.48);
  }

  const sunZ = opts.sunDir?.z ?? 0.5;
  const dayScale = daylightVisualFactor(sunZ, Boolean(opts.targetInReheat));
  const sizeScale = visualSizeFactor(opts.targetVisualAreaM2);
  const contrailScale = trailSightFactor(sunZ, opts.contrail);
  let sunGlare = false;
  let glareScale = 1.0;
  if (opts.sunDir && sunZ > 0.05) {
    const sunUnit = normalize(opts.sunDir);
    if (dot(dir, sunUnit) > 0.97) {
      sunGlare = true;
      glareScale = 0.45;
    }
  }

  const visClarity = clamp(opts.visibilityFrac ?? 1.0, 0.02, 1.0);
  const aspectVisScale = cockpit && offNoseDeg > 55 ? cockpit.sideLookFactor : 1.0;
  const maxRangeM = spec.visualRangeM * aspectVisScale * camoScale * visClarity * dayScale * sizeScale * contrailScale * glareScale;
  if (R > maxRangeM) {
    return {
      detected: false,
      rangeM: R,
      maxRangeM,
      offNoseDeg,
      bodyElDeg,
      lookDownCamo,
      blockedBy: sunGlare ? 'glare' : (visClarity < 0.7 ? 'weather' : 'range'),
    };
  }
  // The sight line over the ground is the costly check, so it comes last.
  if (opts.los && !lineOfSight(opts.los, fighterPos, targetPos, { k: K_OPTICAL }).clear) {
    return { detected: false, rangeM: R, maxRangeM: 0, offNoseDeg, bodyElDeg, lookDownCamo: false, blockedBy: 'terrain' };
  }
  return { detected: true, rangeM: R, maxRangeM, offNoseDeg, bodyElDeg, lookDownCamo, blockedBy: null };
}

/**
 * SPO-15 Berioza / NATO RWR counter-detection: when an opposing aircraft's radar is transmitting
 * within ±62° boresight and radar line-of-sight, an RWR-equipped fighter (never Yak-38M) receives
 * an immediate azimuth alert so flying in EMCON (`radar OFF`) preserves stealth.
 */
export function evaluateFighterRwrWarning(
  fighterAircraftIdOrName: string,
  fighterPos: Vec3,
  emitterPos: Vec3,
  emitterFwd: Vec3 | null | undefined,
  emitterTransmitting: boolean,
  emitterLockingMe: boolean,
  los: LosTerrain | null,
): { detected: boolean; locking: boolean } {
  if (!emitterTransmitting) return { detected: false, locking: false };
  if (!aircraftHasRwr(fighterAircraftIdOrName) || /yak-38/i.test(fighterAircraftIdOrName)) {
    return { detected: false, locking: false };
  }
  const toFighter = sub(fighterPos, emitterPos);
  const R = length(toFighter);
  const maxR = emitterLockingMe ? 135_000 : 110_000;
  if (R < 50 || R > maxR) return { detected: false, locking: false };
  if (R > horizonDistanceM(Math.max(10, emitterPos.z), Math.max(10, fighterPos.z), K_RADAR)) {
    return { detected: false, locking: false };
  }
  if (emitterFwd && dot(normalize(emitterFwd), scale(toFighter, 1 / R)) < Math.cos(62 * DEG)) {
    return { detected: false, locking: false };
  }
  if (los && !lineOfSight(los, emitterPos, fighterPos, { k: K_RADAR }).clear) {
    return { detected: false, locking: false };
  }
  return { detected: true, locking: emitterLockingMe };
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
  /** The aeroplane: the player's flight model reading this type's aircraft.json (src/sim/ai/airframe.ts). */
  airframe: AiAirframe;
  /** Why the aeroplane hit the ground, the sea or broke up; null while it flies. */
  crashed: string | null;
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
  /** Which missile load the flight model was last given (set by the engagement). */
  storesKey?: number;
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
  /** Phase of an escort's weave about its station, radians. */
  weaveRad?: number;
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
  /** Accumulated steady sensor track time (s) on current target before committing a missile shot. */
  shotAcquireS?: number;
  /** Accumulated look-down visual acquisition dwell time (s) against camouflaged low-level targets. */
  visualDwellS?: number;
  /** True while actively searching a coarse AAA/visual spot corridor with onboard radar before own-sensor lock. */
  coarseSearchActive?: boolean;
  /** Seconds remaining of SPO-15 Berioza / RWR alert triggering radar-on investigation. */
  rwrAlertS?: number;
  /** Expiry countdown (s) for a queued Soviet mixed-pair IR salvo follow-up shot. */
  salvoExpireS?: number;
  /** Smoothed estimate of target velocity (m/s) for realistic deflection gunnery. */
  estTargetVel?: Vec3 | null;
  /** Why he has decided to go home; once set it stays. */
  leaving?: Leave;
  /** Attack passes made (a break-away after having fired counts one). */
  passesDone?: number;
  firedSincePass?: boolean;
  outnumberedS?: number;
  /** Where the controller last sent him, and how long ago he lost the controller (s). */
  lastOrder?: { pos: Vec3; ageS: number } | null;
  /** How long the controller has had the shot set up, towards his order to fire. */
  fireOrderS?: number;
  /** Turning side-on to a fighter's radar that locked him: which way, and how much longer. */
  beam?: { from: Vec3; side: 1 | -1; leftS: number } | null;
  /** Running from an enemy he will not meet head-on: seconds more to run. */
  dragS?: number;
  /** Where he is hiding from a radar, and how long since he picked it. */
  mask?: { pos: Vec3 | null; ageS: number } | null;
}

export interface FighterTargetCandidate {
  /** How clear the air is along the line to it (0..1); cloud blocks eyes and optical sight. */
  visibilityFrac?: number;
  /** How clear the air is in the infrared band along the line to it (0..1); used by passive IRST. */
  irVisibilityFrac?: number;
  id: string;
  name: string;
  pos: Vec3;
  vel: Vec3;
  inReheat: boolean;
  /** Infrared signature scale relative to a MiG-23MLD dry baseline (1.0). */
  targetIrScale?: number;
  rcsM2: number;
  ecmDb: number;
  isFighter: boolean;
  /** A type that carries long-range radar missiles. */
  bvrArmed?: boolean;
  /** False only when an opposing fighter is known/seen to be unarmed; defaults to armed. */
  armed?: boolean;
  isPlayer: boolean;
  isHighValue: boolean;
  /** Presented visual side/silhouette area (m²), scaling visual acquisition range. */
  visualAreaM2?: number;
  /** True when this bandit is actively targeting/chasing an allied fighter ("clear my six" priority). */
  threateningAlly?: boolean;
  /** True when this candidate's airborne radar is actively transmitting (triggers SPO-15 / RWR warning). */
  targetRadarEmitting?: boolean;
  /** True when this candidate's airborne radar is locked in STT on this fighter. */
  targetRadarLockingMe?: boolean;
  /** World-space forward boresight vector of this candidate's radar cone. */
  targetFwd?: Vec3;
  /** How thick a condensation trail it is drawing (0..1). Left out: guessed from its height. */
  contrail?: number;
}

export interface FighterTargetSelection {
  candidate: FighterTargetCandidate;
  detectedBy: 'radar' | 'irst' | 'visual' | 'gci' | 'rwr';
  gciMatch: boolean;
  radarDetected: boolean;
  irstDetected: boolean;
  visualDetected: boolean;
  /** Out of every sensor's sight, but remembered: the candidate's position is where it should be by now. */
  remembered: boolean;
  /** Enemy fighters he knows of within 20 km. */
  knownFighters: number;
}

export interface MissileWezResult {
  inEnvelope: boolean;
  rMinM: number;
  rMaxM: number;
  rNezM: number;
  closingMs: number;
  offNoseDeg: number;
  pkScore: number;
}

/**
 * Evaluate all live opposite-team aircraft through this fighter's real sensors (onboard radar,
 * passive IRST, cockpit-ergonomic Mark-1 eyeball, and assigned GCI track), then pick the best
 * engaged target with pair deconfliction and commitment hysteresis. Returns null if nothing is seen.
 */
export function selectFighterTarget(
  st: FighterAiState,
  candidates: ReadonlyArray<FighterTargetCandidate>,
  opts: {
    hostilitiesOpen: boolean;
    gciVector?: NavalGciVector | null;
    alliedTargetIds?: ReadonlySet<string>;
    jammers?: ReadonlyArray<{ id: string; pos: Vec3; powerDb: number }>;
    visibilityFrac?: number;
    sunDir?: Vec3;
    los: LosTerrain | null;
    groundAt: (x: number, y: number) => number;
    air?: AtmosphereField | null;
    decoys?: ReadonlyArray<Decoy>;
    fighterQ?: Quat;
    /**
     * What the pilot has picked up so far. With it, eyes, radar and infrared search take time, and a contact that slips out of view is
     * remembered and carried on along its course. Without it every sensor answers at once.
     */
    senses?: { contacts: Map<string, Contact>; dt: number; skill: number };
    /** What his element partner is going after, and whether the two attack together (Soviet drill). */
    mateTargetId?: string | null;
    pairAttacks?: boolean;
    /** The other side's live surface-to-air missile cover. */
    enemySamZones?: ReadonlyArray<SamThreatZone>;
  },
): FighterTargetSelection | null {
  if (candidates.length === 0) return null;
  const { spec } = st;
  const cosP = Math.cos(st.pitchRad);
  const curFwd: Vec3 = {
    x: Math.sin(st.headingRad) * cosP,
    y: Math.cos(st.headingRad) * cosP,
    z: Math.sin(st.pitchRad),
  };
  const fighterUp = fighterUpFromState(st);
  const visClarity = clamp(opts.visibilityFrac ?? 1.0, 0.02, 1.0);
  const emconSnap = spec.radar?.emconSnapRangeM ?? 0;
  const gciVec = opts.gciVector ?? null;

  let best: FighterTargetSelection | null = null;
  let bestScore = Infinity;
  let knownFighters = 0;
  let knownArmedFighters = 0;
  const style = fighterStyle(spec.aircraftId);
  // What he could make flat out, low down: enough to tell a chase he can never win.
  const topMs = clamp((spec.interceptMach?.[0] ?? 0.92) * 408, 250, 450);

  // Pass 1: evaluate real sensors & contact memory for every candidate so `knownFighters` and `pairAttacks`
  // use this exact tick's sensed air picture (zero ESP, zero 1-tick lag).
  const sensed: Array<{
    c: FighterTargetCandidate;
    dist: number;
    offNoseDeg: number;
    gciMatch: boolean;
    visualDetected: boolean;
    irstDetected: boolean;
    radarDetected: boolean;
    remembered: boolean;
  }> = [];

  for (let c of candidates) {
    let to = sub(c.pos, st.pos);
    let dist = length(to);
    const dir = dist > 1 ? scale(to, 1 / dist) : curFwd;
    const offNoseDeg = Math.acos(clamp(dot(curFwd, dir), -1, 1)) / DEG;

    const gciMatch = Boolean(gciVec && gciVec.targetId === c.id);

    const visualCheck = evaluateFighterVisual(spec, st.pos, curFwd, c.pos, {
      fighterUp,
      targetInReheat: c.inReheat,
      targetVisualAreaM2: c.visualAreaM2,
      sunDir: opts.sunDir,
      visibilityFrac: c.visibilityFrac ?? visClarity,
      contrail: c.contrail,
      los: opts.los,
      groundAt: opts.groundAt,
    });
    let visualDetected = visualCheck.detected;

    let irstDetected = Boolean(
      spec.irst && opts.hostilitiesOpen
      && evaluateFighterIrst(spec.irst, st.pos, curFwd, c.pos, c.vel, {
        fighterUp,
        targetInReheat: c.inReheat,
        targetIrScale: c.targetIrScale,
        visibilityFrac: c.irVisibilityFrac ?? c.visibilityFrac ?? visClarity,
        los: opts.los,
        groundAt: opts.groundAt,
        air: opts.air,
        sunDir: opts.sunDir,
      }).detected,
    );

    const canEmitForCand = Boolean(
      spec.radar && opts.hostilitiesOpen
      && (st.radarEmitting || gciVec?.coarse || !emconSnap || !gciVec || dist <= emconSnap),
    );
    let radarDetected = Boolean(
      spec.radar && canEmitForCand
      && evaluateFighterRadar(spec.radar, st.pos, st.vel, curFwd, c.pos, c.vel, {
        targetRcsM2: c.rcsM2,
        targetEcmDb: c.ecmDb,
        jammers: opts.jammers,
        los: opts.los,
        groundAt: opts.groundAt,
        air: opts.air,
        decoys: opts.decoys,
        fighterQ: opts.fighterQ ?? attitudeFromEuler(st.headingRad, st.pitchRad, st.bankRad),
      }).detected,
    );

    const rwrWarn = (opts.hostilitiesOpen && c.targetRadarEmitting)
      ? evaluateFighterRwrWarning(
          spec.aircraftId ?? (spec.radar ? 'mig-29' : 'yak-38'),
          st.pos,
          c.pos,
          c.targetFwd,
          true,
          Boolean(c.targetRadarLockingMe),
          opts.los,
        )
      : { detected: false, locking: false };
    const rwrDetected = rwrWarn.locking || (rwrWarn.detected && !gciVec && dist <= 68_000);

    let remembered = false;
    if (opts.senses) {
      let contact = opts.senses.contacts.get(c.id);
      if (!contact) opts.senses.contacts.set(c.id, (contact = newContact(c.pos, c.vel)));
      const cued = gciMatch || rwrDetected;
      const known = stepContact(contact, {
        pos: c.pos,
        vel: c.vel,
        visual: visualCheck.detected,
        visualNeedS: spotTimeS(visualCheck.rangeM, visualCheck.maxRangeM, {
          cued: cued || contact.radar.held || contact.irst.held,
          skill: opts.senses.skill,
          slow: visualCheck.lookDownCamo ? 1.5 * (spec.cockpit?.crewVisualDwellScale ?? 1) : 1,
        }),
        radar: radarDetected,
        irst: irstDetected,
        cued,
        skill: opts.senses.skill,
      }, opts.senses.dt);
      visualDetected = known.visual;
      radarDetected = known.radar;
      irstDetected = known.irst;
      remembered = known.memory;
      if (remembered && !gciMatch && !rwrDetected) {
        // Nothing has it now: he goes on towards where it should be.
        const pos = rememberedPosition(contact);
        c = { ...c, pos, vel: contact.lastVel };
        to = sub(pos, st.pos);
        dist = length(to);
      }
    }

    if (!gciMatch && !visualDetected && !irstDetected && !radarDetected && !rwrDetected && !remembered) continue;
    if (c.isFighter && !c.isHighValue && dist < 20_000) {
      knownFighters++;
      if (c.armed !== false) knownArmedFighters++;
    }
    sensed.push({ c, dist, offNoseDeg, gciMatch, visualDetected, irstDetected, radarDetected, remembered });
  }

  // Pass 2: score only the contacts actually sensed; Soviet pair-attack yields when an armed enemy fighter is sensed within 20 km.
  const effectivePairAttacks = Boolean(opts.pairAttacks) && knownArmedFighters === 0;
  for (const { c, dist, offNoseDeg, gciMatch, visualDetected, irstDetected, radarDetected, remembered } of sensed) {
    const detectedBy: FighterTargetSelection['detectedBy'] = radarDetected
      ? 'radar'
      : irstDetected
        ? 'irst'
        : visualDetected
          ? 'visual'
          : gciMatch
            ? 'gci'
            : 'rwr';

    const sensorScale = (radarDetected || irstDetected || visualDetected)
      ? 0.62
      : remembered && !gciMatch
        ? 1.2
        : gciMatch
        ? (gciVec?.coarse ? 1.40 : (gciVec && !gciVec.fresh ? 1.28 : 0.95))
        : (c.targetRadarLockingMe ? 0.90 : 1.18);
    const geomScale = 1 + (offNoseDeg / 180) * 0.45;
    const roleScale = (c.isFighter && dist < 30_000)
      ? 0.70
      : c.isHighValue
        ? 0.80
        : !c.isFighter
          ? 1.15
          : 0.95;
    const mateTarget = opts.mateTargetId === c.id;
    const deconflictScale = (opts.alliedTargetIds?.has(c.id) && candidates.length > 1 && !(mateTarget && effectivePairAttacks)) ? 1.55 : 1.0;
    const worth = targetWorth({
      style,
      isFighter: c.isFighter,
      isHighValue: c.isHighValue,
      rangeM: dist,
      threatensMe: c.isFighter && threatens(st.pos, c.pos, c.vel),
      mateTarget,
      pairAttacks: effectivePairAttacks,
      hopelessChase: hopelessChase(st.pos, c.pos, c.vel, topMs),
      underEnemySams: Boolean(opts.enemySamZones?.some((z) => Math.hypot(c.pos.x - z.pos.x, c.pos.y - z.pos.y) < z.maxRangeM * 0.8)),
      leashUse: Math.hypot(c.pos.x - st.homePos.x, c.pos.y - st.homePos.y) / Math.max(1, spec.maxLeashM),
    }) * (style.controlled && gciMatch ? 0.8 : 1);
    const allyDefenseScale = c.threateningAlly ? 0.55 : 1.0;
    const stickinessScale = st.targetId === c.id ? 0.78 : 1.0;
    const score = dist * sensorScale * geomScale * roleScale * deconflictScale * allyDefenseScale * stickinessScale * worth;

    if (score < bestScore) {
      bestScore = score;
      best = { candidate: c, detectedBy, gciMatch, radarDetected, irstDetected, visualDetected, remembered, knownFighters: 0 };
    }
  }
  if (best) best.knownFighters = knownFighters;
  return best;
}

/**
 * Dynamic kinematic Weapon Engagement Zone (WEZ) & shot probability evaluator.
 * Scales missile reach with altitude air density, closing velocity, off-boresight angle, and shooter G load
 * so AI fighters hold fire on low-Pk tail chases and launch decisively inside high-Pk baskets.
 */
export function evaluateMissileWez(opts: {
  weaponId: string;
  weaponSpec?: WeaponSpec | null;
  isSarh: boolean;
  shooterPos: Vec3;
  shooterVel: Vec3;
  shooterFwd: Vec3;
  shooterG: number;
  targetPos: Vec3;
  targetVel: Vec3;
  targetInReheat: boolean;
  salvoFollowup?: boolean;
}): MissileWezResult {
  const { weaponId, weaponSpec, isSarh, shooterPos, shooterVel, shooterFwd, shooterG, targetPos, targetVel, targetInReheat, salvoFollowup } = opts;
  const to = sub(targetPos, shooterPos);
  const dist = Math.max(1, length(to));
  const u = scale(to, 1 / dist);
  const offNoseDeg = Math.acos(clamp(dot(shooterFwd, u), -1, 1)) / DEG;
  const closingMs = -dot(sub(targetVel, shooterVel), u);
  const midZ = Math.max(0, (shooterPos.z + targetPos.z) * 0.5);
  const sigma = atmosphere(midZ).density / 1.225;
  const altBoost = clamp(Math.pow(1 / Math.max(sigma, 0.22), 0.26), 0.92, 1.42);
  const dlz = weaponSpec
    ? computeAaDlz({
        weapon: weaponSpec,
        weaponLabel: weaponId,
        shooterPos,
        shooterVel,
        targetPos,
        targetVel,
        locked: true,
      })
    : null;

  if (isSarh) {
    const baseMax = weaponId === 'r-33'
      ? 42_000
      : (weaponId === 'aim-7m' || weaponId === 'skyflash')
        ? 34_000
        : weaponId === 'r-27r'
          ? 21_000
          : weaponId === 'r-24r'
            ? 17_000
            : 24_000;
    const rMinM = dlz ? Math.max(weaponId === 'r-33' ? 8_000 : 3_200, dlz.rMinM) : (weaponId === 'r-33' ? 10_000 : 4_500);
    const closureScale = clamp(0.68 + closingMs / 750, 0.32, 1.38);
    const rMaxM = dlz ? dlz.rMaxM : baseMax * altBoost * closureScale;
    const rNezM = dlz ? dlz.rNeM : rMaxM * 0.64;
    const rangeScore = dist <= rNezM ? 1.0 : clamp(1 - (dist - rNezM) / Math.max(rMaxM - rNezM, 1), 0, 1);
    const gScore = clamp(1 - Math.max(0, shooterG - 3.5) * 0.22, 0.15, 1);
    const angleScore = clamp(1 - Math.max(0, offNoseDeg - 12) / 18, 0.25, 1);
    const closeScore = closingMs >= 120 ? 1.0 : clamp(0.45 + closingMs / 250, 0.1, 1);
    const pkScore = rangeScore * gScore * angleScore * closeScore;
    const inEnvelope = dist >= rMinM && dist <= rMaxM && offNoseDeg <= 22 && shooterG <= 5.6;
    return { inEnvelope, rMinM, rMaxM, rNezM, closingMs, offNoseDeg, pkScore };
  }

  const tSpd = Math.max(1, length(targetVel));
  const tFwd = scale(targetVel, 1 / tSpd);
  const rearQuarter = dot(u, tFwd) > 0.25;
  const isR73 = weaponId === 'r-73';
  const isAim9L = weaponId === 'aim-9l';
  const isRedTop = weaponId === 'red-top';
  const rearBase = isAim9L ? 8_200 : isR73 ? 6_800 : isRedTop ? 6_500 : 3_800;
  const frontBase = isAim9L
    ? (targetInReheat ? 6_400 : 4_800)
    : isR73
      ? (targetInReheat ? 5_200 : 3_800)
      : isRedTop
        ? (targetInReheat ? 4_800 : 3_000)
        : (targetInReheat ? 2_800 : 1_800);
  const baseRange = rearQuarter ? rearBase : frontBase;
  const chasePenalty = closingMs < -25 ? clamp(1 + (closingMs + 25) / 160, 0.32, 1.0) : 1.0;
  const closureScale = clamp(0.84 + closingMs / 950, 0.55, 1.25) * chasePenalty;
  const rMinM = dlz ? Math.max(550, dlz.rMinM) : 650;
  const aspectScale = rearQuarter ? 1.05 : (targetInReheat ? 0.92 : 0.68);
  const rMaxM = dlz
    ? Math.min(dlz.rMaxM * aspectScale * (salvoFollowup ? 1.15 : 1.0), baseRange * 1.45)
    : baseRange * clamp(altBoost * 0.94, 0.92, 1.22) * closureScale * (salvoFollowup ? 1.2 : 1.0);
  const rNezM = dlz ? Math.min(rMaxM * 0.78, dlz.rNeM * aspectScale) : rMaxM * 0.68;
  const maxOffDeg = isR73 ? 34 : isAim9L ? 26 : isRedTop ? 22 : 17;
  const rangeScore = dist <= rNezM ? 1.0 : clamp(1 - (dist - rNezM) / Math.max(rMaxM - rNezM, 1), 0, 1);
  const gScore = clamp(1 - Math.max(0, shooterG - 4.2) * 0.18, 0.2, 1);
  const angleScore = clamp(1 - Math.max(0, offNoseDeg - maxOffDeg * 0.55) / Math.max(maxOffDeg * 0.65, 1), 0.25, 1);
  const pkScore = rangeScore * gScore * angleScore;
  const inEnvelope = dist >= rMinM && dist <= rMaxM && offNoseDeg <= maxOffDeg && shooterG <= 6.8;
  return { inEnvelope, rMinM, rMaxM, rNezM, closingMs, offNoseDeg, pkScore };
}

export interface FighterAiStepInput {
  /** What his senses have actually picked up of the target (see `senses` in selectFighterTarget). Left out: every sensor answers at once. */
  acquired?: { visual: boolean; radar: boolean; irst: boolean; memory: boolean };
  dt: number;
  hostilitiesOpen: boolean;
  /** Engaged target position (player aircraft, or opponent AI aircraft in team-vs-team combat). */
  playerPos: Vec3;
  playerVel: Vec3;
  playerInReheat: boolean;
  playerIrScale?: number;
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
  /** That aircraft's velocity, so the escort can hold station on it. */
  escortAnchorVel?: Vec3 | null;
  /**
   * Live Soviet shipborne / land EWR / MiG-31 airborne GCI vector (from NavalRadarNetwork).
   * - `NavalGciVector`: Soviet GCI has a confirmed (or coasting) track and is vectoring this fighter.
   * - `null` or omitted: no controller is directing this fighter (no network, or no track in range).
   *   It then knows only what its own eyes, radar, infrared search and warning receiver find.
   */
  gciVector?: NavalGciVector | null;
  /** True if this fighter currently has a live SARH missile in flight requiring STT illumination. */
  sarhMissileInFlight?: boolean;
  /** True if a hostile missile is closing on this fighter within 6.5 km. */
  missileThreatClosing: boolean;
  /** Optional world position of the closing missile (checks cockpit blind-six reaction lag!). */
  missileThreatPos?: Vec3 | null;
  /** Optional velocity of the closing missile for ttgS-phased defensive maneuvering. */
  missileThreatVel?: Vec3 | null;
  /** True if the closing missile is passive IR (Red Top / AIM-9L / R-60M / R-73) with no RWR launch warning. */
  missileThreatIsIr?: boolean;
  /** True when caller (`Engagement.pilotKnowsOfMissile`) has already applied cockpit reaction delay. */
  missileAlreadyReacted?: boolean;
  /** True if the closing missile is a radar-guided SAM — beams emitter & dives under radar floor. */
  missileThreatIsSam?: boolean;
  /** Optional SAM fire-control radar origin so fighter beams 90 deg to the emitter radar. */
  samEmitterPos?: Vec3 | null;
  /** Active unsuppressed hostile SAM threat rings to avoid when not in active defensive evasion. */
  samThreatZones?: ReadonlyArray<SamThreatZone>;
  /** Active hostile AAA/SPAAG gun site firing at this fighter (breaks/climbs clear when not defensive). */
  aaaThreatPos?: Vec3 | null;
  /** Optical atmospheric clarity (0..1) for visual pickup degradation in Icelandic cloud/rain. */
  visibilityFrac?: number;
  /** Infrared atmospheric clarity (0..1) for IRST pickup degradation in cloud/rain. */
  irVisibilityFrac?: number;
  /** Target presented visual cross-section (m²) & world sun direction for night/glare/contrail checks. */
  playerVisualAreaM2?: number;
  sunDir?: Vec3;
  /** SPO-15 Berioza / RWR emitter awareness from engaged target's radar. */
  playerRadarEmitting?: boolean;
  playerRadarLockingMe?: boolean;
  playerFwd?: Vec3;
  /** Optional real seeker LOS/weather/sun check pre-computed by Engagement via observeHeat. */
  irSeekerReady?: boolean;
  /** True if a friendly aircraft sits inside this fighter's forward firing cone closer than the target. */
  friendlyInFireCone?: boolean;
  /** True if an allied missile from another shooter is already inbound on this target. */
  alliedMissileClosing?: boolean;
  /** Optional airframe damage effects (reduced lift, control authority, thrust, engine fire, extra drag, fuel leak). */
  airframeFx?: AirframeFx | null;
  /** Mortally damaged: break off and head home. */
  crippled?: boolean;
  /** Optional damaged weapon/radar availability flags. */
  weaponAvail?: AiWeaponAvailability;
  /** True if this fighter currently carries live IR flares (enables throttle-chop IR defense). */
  hasFlares?: boolean;
  /** Hostile standoff barrage jammers (e.g. Tu-16K Badger-H) attenuating onboard fighter radar within ±18°. */
  jammers?: ReadonlyArray<{ id: string; pos: Vec3; powerDb: number }>;
  los: LosTerrain | null;
  groundAt: (x: number, y: number) => number;
  air?: AtmosphereField | null;
  decoys?: ReadonlyArray<Decoy>;
  fighterQ?: Quat;
  /** Skill scale from campaign difficulty (0.65 rookie .. 1.15 ace). */
  skill: number;
  /** Enemy and friendly fighters (himself included) he knows of close by. Left out: he does not weigh the odds. */
  odds?: { enemies: number; friends: number } | null;
  /** In a pair attacking one target: the one further off swings wide while the nearer goes in. */
  pairSupport?: boolean;
  /** Coordinated 2-ship element role and partner telemetry for BVR bracket, drag-and-bag, and Grinder tactics. */
  pairRole?: 'lead' | 'wing' | null;
  matePos?: Vec3 | null;
  mateMode?: FighterAiMode | null;
  mateDefensive?: boolean;
  mateSpiked?: boolean;
  mateDragging?: boolean;
  /** WeaponSpecs wired from Engagement for real kinematic DLZ shot discipline. */
  bvrWeaponSpec?: WeaponSpec | null;
  irWeaponSpec?: WeaponSpec | null;
  /** Thickness of the target's condensation trail (0..1). */
  playerContrail?: number;
  /** Where a sweeping fighter's controller last reported the enemy, when there is nothing to intercept yet. */
  sweepToward?: Vec3 | null;
  /** The target is a type that carries long-range radar missiles. */
  playerBvrArmed?: boolean;
  /** ... and that stays to turn in a close fight. */
  playerDogfighter?: boolean;
  /** An enemy fighter whose radar his own warning receiver hears locked on him: where it is. */
  spikeFrom?: Vec3 | null;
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

/** An escort's station: this far behind the aircraft it covers, weaving this far either side, once in this many seconds. */
const ESCORT_TRAIL_M = 1_500;
const ESCORT_WEAVE_M = 2_500;
const ESCORT_WEAVE_PERIOD_S = 70;
/** Throttle while breaking against a heat-seeking missile with flares to drop (0 idle, 1 military). */
const FLARE_DEFENCE_POWER = 0.3;
/** Inside this distance of its target an intercepting aircraft goes to full power. */
const FULL_POWER_RANGE_M = 25_000;
/** A controlled pilot who loses his controller flies the last order this long, then searches round it this long (s). Estimated. */
const LAST_ORDER_S = 75;
const SEARCH_S = 75;
/** Inside this distance he does not break off for being outnumbered (estimated). */
const ROOM_TO_LEAVE_M = 8_000;

export function createFighterAi(
  pos: Vec3,
  headingRad: number,
  speedMs: number,
  homePos: Vec3,
  carrierTethered: boolean,
  spec: FighterAiSpec,
  aircraft: AircraftSpec,
  runways?: ReadonlyArray<RunwaySpec>,
): FighterAiState {
  const sp = clamp(speedMs, 145, Math.max(320, spec.maxMach * 300));
  const vel: Vec3 = { x: Math.sin(headingRad) * sp, y: Math.cos(headingRad) * sp, z: 0 };
  const pilot: Omit<FighterAiState, 'airframe'> = {
    spec,
    crashed: null,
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
    shotAcquireS: 0,
    visualDwellS: 0,
    coarseSearchActive: false,
    salvoExpireS: 0,
    estTargetVel: null,
  };
  const state = pilot as FighterAiState;
  state.airframe = createAiAirframe(aircraft, state, undefined, undefined, runways);
  return state;
}

/** The best pilots follow down to about 200 ft, average ones to about 500 ft, weak ones to about 1,000 ft (skill as the difficulty sets it). */
export function lowFlyingFloorM(skill: number): number {
  return skill >= 1.2 ? 61 : skill >= 0.9 ? 152 : 305;
}

/** Seconds the controller takes, with the shot set up, to pass the order to fire (estimated). */
export const FIRE_ORDER_S = 3;
/** Range inside which he orders a heat missile shot on an intercept (estimated). */
const IR_ORDER_RANGE_M = 8_000;
/** How far a sweeping fighter moves his patrol forward (estimated). */
export const SWEEP_AHEAD_M = 40_000;
/** A Lightning stays low until this close, over the ground, to a fighter with long-range missiles, then pulls up at it (estimated). */
const SNAP_UP_M = 7_500;
/** How far under his height he aims, 5 km ahead, on the way down: about 25 degrees. */
const DIVE_M = 2_300;
/**
 * Against a better dogfighter with long-range missiles a Lightning does not fight at all: he shows himself, turns away low and flat out,
 * and draws the enemy after him. He turns when an enemy that is pointing at him has his radar locked on him inside the first range, and
 * inside the second whichever way the enemy is going (estimated).
 */
const DRAG_LOCKED_M = 50_000;
const DRAG_M = 36_000;
/** He keeps running this long after the reason has gone, s (estimated). */
const DRAG_HOLD_S = 10;
/** An enemy this close behind is chasing him (estimated). */
const CHASED_M = 12_000;
/** Closer than this he presses on instead of turning side-on to a lock (estimated). */
const BEAM_MIN_M = 8_000;
/** He stays side-on this long after the lock breaks (estimated). */
const BEAM_HOLD_S = 5;
/** Above this height there is no ground to hide behind (estimated). */
const MASK_BELOW_AGL_M = 2_500;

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
  if (st.salvoExpireS !== undefined && st.salvoExpireS > 0) {
    st.salvoExpireS = Math.max(0, st.salvoExpireS - dt);
    if (st.salvoExpireS <= 0 && st.salvoWeaponId) {
      st.salvoWeaponId = null;
      st.salvoFollowupS = 0;
    }
  }

  const hasTarget = (inp.hasHostileTarget ?? true) && inp.playerAlive;
  const toPlayer = sub(inp.playerPos, st.pos);
  const distToPlayer = length(toPlayer);
  const distFromHome = Math.hypot(st.pos.x - st.homePos.x, st.pos.y - st.homePos.y);

  const cosP0 = Math.cos(st.pitchRad);
  const curFwd: Vec3 = {
    x: Math.sin(st.headingRad) * cosP0,
    y: Math.cos(st.headingRad) * cosP0,
    z: Math.sin(st.pitchRad),
  };

  // ---- 1. Sensor & Tactical Mode Selection (Lazur GCI + EMCON Radar + Passive IRST + Cockpit Blind-Six) ----
  const fx = inp.airframeFx ?? null;
  const thrustFrac = fx && fx.thrust.length > 0 ? clamp(fx.thrust.reduce((a, b) => a + b, 0) / fx.thrust.length, 0, 1) : 1;
  const engineBurning = Boolean(fx?.engineFire.some(Boolean));
  const liftFrac = fx ? clamp((fx.liftLeft + fx.liftRight) * 0.5, 0, 1) : 1;
  const pitchAuth = fx ? clamp(fx.pitch * Math.max(0.25, fx.controlRate), 0.05, 1) : 1;
  const severelyHurt = thrustFrac <= 0.1 || liftFrac < 0.55 || pitchAuth < 0.35;

  const irOp = inp.weaponAvail?.irOperable ?? true;
  const bvrOp = inp.weaponAvail?.bvrOperable ?? true;
  const gunOp = inp.weaponAvail?.gunOperable ?? true;
  const radarOp = inp.weaponAvail?.radarOperable ?? true;

  const style = fighterStyle(spec.aircraftId);
  // An escort stays with its charge to the ordinary reserve; others of a cautious type leave sooner.
  const bingo = st.fuelKg <= spec.bingoFuelKg * (st.escortPlayer ? 1 : style.fuelMargin) || severelyHurt;
  const abortDamaged = (!radarOp && st.bvrMissilesLeft > 0 && st.missilesLeft === 0)
    || engineBurning
    || ((fx?.fuelLeakKgS ?? 0) > 1.5);
  const outOfWeapons = (!irOp || st.missilesLeft <= 0) && (!bvrOp || st.bvrMissilesLeft <= 0) && (!gunOp || st.gunRoundsLeft <= 10);
  const doctrine = spec.doctrine ?? 'carrier-cap';
  const pastLeash = st.carrierTethered
    ? distFromHome > spec.maxLeashM
    : st.escortPlayer
      ? distFromHome > Math.min(spec.maxLeashM, 75_000)
      : distFromHome > Math.max(spec.maxLeashM, 110_000);

  const gciVec = inp.gciVector ?? null;
  const gciDetected = hasTarget && gciVec !== null;

  // Constant Peg cockpit visibility, fuselage belly blind zone & look-down ground camouflage
  const cockpit = spec.cockpit;
  const fighterUp = fighterUpFromState(st);
  const visClarity = clamp(inp.visibilityFrac ?? 1.0, 0.02, 1.0);
  const visCheck = hasTarget
    ? evaluateFighterVisual(spec, st.pos, curFwd, inp.playerPos, {
        fighterUp,
        targetInReheat: inp.playerInReheat,
        targetVisualAreaM2: inp.playerVisualAreaM2,
        sunDir: inp.sunDir,
        visibilityFrac: visClarity,
        contrail: inp.playerContrail,
        los: inp.los,
        groundAt: inp.groundAt,
      })
    : null;
  let visualDetected = false;
  if (inp.acquired) {
    visualDetected = Boolean(visCheck?.detected) && inp.acquired.visual;
  } else if (visCheck?.detected) {
    if (!visCheck.lookDownCamo) {
      visualDetected = true;
      st.visualDwellS = Math.min(3, (st.visualDwellS ?? 0) + dt);
    } else {
      const dwellNeed = 0.9 * (cockpit?.crewVisualDwellScale ?? 1.0);
      st.visualDwellS = Math.min(3, (st.visualDwellS ?? 0) + dt);
      visualDetected = st.visualDwellS >= dwellNeed;
    }
  } else {
    st.visualDwellS = Math.max(0, (st.visualDwellS ?? 0) - dt * 1.5);
  }

  // Passive IRST check (TP-23M / OLS-29 / OEPS-27) — ZERO RWR signature, nose-radome mask & look-down thermal clutter
  const irClarity = clamp(inp.irVisibilityFrac ?? inp.visibilityFrac ?? 1.0, 0.02, 1.0);
  const irstCheck = (spec.irst && hasTarget && inp.hostilitiesOpen && !bingo && !pastLeash)
    ? evaluateFighterIrst(spec.irst, st.pos, curFwd, inp.playerPos, inp.playerVel, {
        fighterUp,
        targetInReheat: inp.playerInReheat,
        targetIrScale: inp.playerIrScale,
        visibilityFrac: irClarity,
        los: inp.los,
        groundAt: inp.groundAt,
        air: inp.air,
        sunDir: inp.sunDir,
      })
    : null;
  const irstDetected = Boolean(irstCheck?.detected) && (inp.acquired?.irst ?? true);

  // SPO-15 Berioza / RWR counter-detection when the target is actively radiating toward this fighter
  const rwrWarn = (hasTarget && inp.hostilitiesOpen && inp.playerRadarEmitting)
    ? evaluateFighterRwrWarning(
        spec.aircraftId ?? (spec.radar ? 'mig-29' : 'yak-38'),
        st.pos,
        inp.playerPos,
        inp.playerFwd,
        true,
        Boolean(inp.playerRadarLockingMe),
        inp.los,
      )
    : { detected: false, locking: false };
  if (rwrWarn.locking) {
    st.rwrAlertS = 10.0;
  } else {
    st.rwrAlertS = Math.max(0, (st.rwrAlertS ?? 0) - dt);
  }
  const rwrAlertActive = (st.rwrAlertS ?? 0) > 0 || (rwrWarn.detected && !gciDetected && distToPlayer <= 68_000);

  // Soviet Lazur GCI / 2-ship Grinder EMCON: keep onboard radar OFF when wing stealthily flanks behind a spiked/dragging lead
  const coarseGci = Boolean(gciDetected && gciVec?.coarse);
  const emconSnap = spec.radar?.emconSnapRangeM ?? 0;
  const grinderStealthEmcon = Boolean(
    style.snapUp && inp.pairRole === 'wing' && (inp.mateDragging || inp.mateSpiked || inp.mateDefensive)
    && !rwrAlertActive && !inp.sarhMissileInFlight && distToPlayer > 14_000,
  );
  const bracketWingEmcon = Boolean(
    !style.snapUp && inp.pairRole === 'wing' && inp.matePos && gciDetected
    && !rwrAlertActive && !inp.sarhMissileInFlight && distToPlayer > 24_000,
  );
  if (!spec.radar || !radarOp || !inp.hostilitiesOpen || bingo || pastLeash || !hasTarget || grinderStealthEmcon || bracketWingEmcon) {
    st.radarEmitting = false;
  } else if (emconSnap > 0 && gciDetected && !coarseGci && !rwrAlertActive && !inp.sarhMissileInFlight && distToPlayer > emconSnap) {
    st.radarEmitting = false;
  } else {
    st.radarEmitting = true;
  }

  // Onboard airborne intercept radar check (only when radarEmitting is true!)
  const radarCheck = (spec.radar && st.radarEmitting && hasTarget)
    ? evaluateFighterRadar(spec.radar, st.pos, st.vel, curFwd, inp.playerPos, inp.playerVel, {
        targetRcsM2: inp.playerRcsM2,
        targetEcmDb: inp.playerEcmDb,
        jammers: inp.jammers,
        los: inp.los,
        groundAt: inp.groundAt,
        air: inp.air,
        decoys: inp.decoys,
        fighterQ: inp.fighterQ ?? attitudeFromEuler(st.headingRad, st.pitchRad, st.bankRad),
      })
    : null;
  const radarDetected = Boolean(radarCheck?.detected) && (inp.acquired?.radar ?? true);
  // Seen in search is not yet a lock: a radar missile needs the radar to TRACK, which happens closer in (trackSnrDb).
  const radarTracked = radarDetected && Boolean(radarCheck?.tracked);
  st.coarseSearchActive = coarseGci && !radarDetected && !irstDetected && !visualDetected;

  st.gciAlerted = inp.hostilitiesOpen && gciDetected && !bingo && !outOfWeapons && !pastLeash;
  st.gciDetectedBy = st.gciAlerted ? (gciVec?.detectedByName ?? 'Soviet GCI') : null;
  st.gciRadarName = st.gciAlerted ? (gciVec?.radarName ?? 'Air-Search Radar') : null;
  st.gciCoasting = st.gciAlerted && Boolean(gciVec && !gciVec.fresh);

  if (style.controlled) {
    if (gciVec && inp.hostilitiesOpen) st.lastOrder = { pos: { ...gciVec.interceptPos }, ageS: 0 };
    else if (st.lastOrder) st.lastOrder.ageS += dt;
    if (st.lastOrder && (st.lastOrder.ageS > LAST_ORDER_S + SEARCH_S || st.leaving || bingo)) st.lastOrder = null;
  }

  const targetAlive = gciVec ? (gciVec.isPlayer ? inp.playerAlive : true) : hasTarget;
  const canEngage = inp.hostilitiesOpen && targetAlive && !bingo && !outOfWeapons && !pastLeash
    && (gciDetected || radarDetected || irstDetected || visualDetected || rwrAlertActive || Boolean(inp.acquired?.memory && hasTarget));

  // BVR-barrier (MiG-31), slash-intercept (MiG-23MLD), and escort-bnz (Lightning F.6) extend supersonically instead of turning slow!
  const avoidsTurnfight = style.closeFight !== 'turn';
  if (avoidsTurnfight && canEngage && !inp.sarhMissileInFlight) {
    const tooClose = distToPlayer < style.breakAwayM;
    // An enemy coming at him from the side gets a missile in the face, not a tail to chase.
    const turnIn = style.snapUp && irOp && st.missilesLeft > 0 && distToPlayer > 2_500 && threatens(st.pos, inp.playerPos, inp.playerVel);
    const passingAbeam = !turnIn && distToPlayer < Math.max(5_000, style.breakAwayM) && dot(curFwd, normalize(toPlayer)) < 0.05;
    if (tooClose || passingAbeam) {
      if (st.extendTimerS <= 0 && st.firedSincePass) {
        st.passesDone = (st.passesDone ?? 0) + 1;
        st.firedSincePass = false;
      }
      st.extendTimerS = style.breakAwayS;
    }
  }

  // Whether to stay. An escort does not leave the aircraft it covers for any of these.
  if (!st.leaving && !st.escortPlayer && inp.hostilitiesOpen && hasTarget && st.extendTimerS <= 0 && !inp.sarhMissileInFlight) {
    const why = reasonToLeave({
      style,
      passesDone: st.passesDone ?? 0,
      enemies: inp.odds?.enemies ?? 0,
      friends: inp.odds?.friends ?? 1,
      hasMissiles: (irOp && st.missilesLeft > 0) || (bvrOp && st.bvrMissilesLeft > 0) || (spec.missiles + (spec.bvrMissiles ?? 0)) === 0,
    });
    // Turning his back on an enemy already close would only give him the shot: odds count while there is room to get away.
    if (why === 'outnumbered' && distToPlayer > ROOM_TO_LEAVE_M) {
      st.outnumberedS = (st.outnumberedS ?? 0) + dt;
      if (st.outnumberedS >= 4) st.leaving = why;
    } else {
      st.outnumberedS = 0;
      if (why !== 'outnumbered') st.leaving = why;
    }
  }

  const closeMerge = !avoidsTurnfight && (
    visualDetected
    || (irstDetected && distToPlayer <= 10_000)
    || (radarDetected && distToPlayer <= 8_000)
  );

  // Cockpit blind-six reaction lag against silent IR bounces (only when caller hasn't already applied reaction latency)
  let defensiveBreak = false;
  if (inp.missileThreatClosing && inp.hostilitiesOpen) {
    const mInBlindSix = !inp.missileAlreadyReacted && Boolean(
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
  } else if (inp.crippled || bingo || abortDamaged || pastLeash || (st.leaving && st.extendTimerS <= 0) || (outOfWeapons && (st.carrierTethered || doctrine === 'bvr-barrier' || doctrine === 'escort-bnz'))) {
    st.mode = 'rtb';
  } else if (st.extendTimerS > 0 && canEngage && !inp.sarhMissileInFlight) {
    st.mode = 'extend';
  } else if (canEngage) {
    st.mode = closeMerge ? 'dogfight' : 'intercept';
  } else {
    st.mode = 'cap';
  }
  if (st.mode !== prevMode) out.modeChanged = st.mode;
  if (st.mode !== 'defensive') st.mask = null;

  st.radarLocked = radarTracked && (st.mode === 'intercept' || st.mode === 'dogfight');
  st.irstLocked = irstDetected && (st.mode === 'intercept' || st.mode === 'dogfight');
  st.illuminating = st.radarLocked && Boolean(inp.sarhMissileInFlight);

  const liveSensorTrack = hasTarget && (radarDetected || irstDetected || visualDetected);
  if (liveSensorTrack) {
    st.shotAcquireS = Math.min(10, (st.shotAcquireS ?? 0) + dt);
  } else {
    st.shotAcquireS = Math.max(0, (st.shotAcquireS ?? 0) - dt * 1.5);
  }

  // How low he is prepared to follow, above the ground under him: it is the pilot's nerve, not a limit of the aeroplane.
  const floorAgl = lowFlyingFloorM(inp.skill);
  const floorZ = Math.max(0, inp.groundAt(st.pos.x, st.pos.y)) + floorAgl;

  // ---- 2. Desired Steering Target & Throttle ----
  let targetPos: Vec3;
  let throttle = 0.78;
  let desiredMaxG = 3.5;
  // The true airspeed to hold (null: use full or flare-defence power).
  let holdSpeedMs: number | null = null;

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
    const cosP = Math.cos(st.pitchRad);
    const myVel: Vec3 = {
      x: Math.sin(st.headingRad) * cosP * st.speedMs,
      y: Math.cos(st.headingRad) * cosP * st.speedMs,
      z: Math.sin(st.pitchRad) * st.speedMs,
    };
    const ttgS = inp.missileThreatPos
      ? missileTtgS(inp.missileThreatPos, inp.missileThreatVel, st.pos, myVel)
      : 5.0;
    const isIr = Boolean(inp.missileThreatIsIr && !inp.missileThreatIsSam);

    if (ttgS > 9.0) {
      // Phase 1 (Long-range BVR / outer IR): crank or drag cold without burning energy in a premature max-G break
      if (isIr && inp.missileThreatPos) {
        targetPos = { ...awayFrom(st.pos, inp.missileThreatPos, 6000), z: Math.max(400, st.pos.z - 400) };
        throttle = 0.85;
      } else {
        const refVec = (inp.missileThreatIsSam && inp.samEmitterPos)
          ? sub(inp.samEmitterPos, st.pos)
          : inp.missileThreatPos ? sub(inp.missileThreatPos, st.pos) : toPlayer;
        const crankHdg = Math.atan2(refVec.x, refVec.y) + st.breakSign * (Math.PI * 0.45);
        targetPos = {
          x: st.pos.x + Math.sin(crankHdg) * 5_500,
          y: st.pos.y + Math.cos(crankHdg) * 5_500,
          z: Math.max(450, st.pos.z - 450),
        };
        throttle = 1.0;
      }
      desiredMaxG = Math.min(spec.maxG, 4.5);
    } else if (ttgS > 4.0) {
      // Phase 2 (Midgame): 90 deg Doppler notch + altitude drop vs radar/SAM; orthogonal dry break vs IR
      if (inp.missileThreatIsSam || !isIr) {
        const emitterVec = (inp.missileThreatIsSam && inp.samEmitterPos)
          ? sub(inp.samEmitterPos, st.pos)
          : inp.missileThreatPos ? sub(inp.missileThreatPos, st.pos) : toPlayer;
        const notchHdg = Math.atan2(emitterVec.x, emitterVec.y) + st.breakSign * (Math.PI * 0.5);
        const localGnd = Math.max(inp.groundAt(st.pos.x, st.pos.y), 0);
        targetPos = {
          x: st.pos.x + Math.sin(notchHdg) * 5_500,
          y: st.pos.y + Math.cos(notchHdg) * 5_500,
          z: inp.missileThreatIsSam
            ? Math.max(localGnd + 95, Math.min(st.pos.z - 650, localGnd + 240))
            : Math.max(400, st.pos.z - 550),
        };
        desiredMaxG = Math.min(spec.maxG, 6.5);
        throttle = 1.0;
      } else {
        const threatVec = inp.missileThreatPos ? sub(inp.missileThreatPos, st.pos) : toPlayer;
        const breakHdg = Math.atan2(threatVec.x, threatVec.y) + st.breakSign * (Math.PI * 0.55);
        targetPos = {
          x: st.pos.x + Math.sin(breakHdg) * 4000,
          y: st.pos.y + Math.cos(breakHdg) * 4000,
          z: Math.max(400, st.pos.z - 500),
        };
        if (dragNotBreak(st.pos, inp.missileThreatPos, true)) {
          targetPos = { ...awayFrom(st.pos, inp.missileThreatPos!, 6000), z: Math.max(400, st.pos.z - 500) };
        }
        desiredMaxG = Math.min(spec.maxG, 6.0);
        throttle = inp.hasFlares ? 0.35 : 0.9;
      }
    } else {
      // Phase 3 (Terminal <= 4 s): maximum-G slice orthogonal to missile velocity/LOS + dry chop if popping flares
      const sliceRef = (inp.missileThreatVel && length(inp.missileThreatVel) > 50)
        ? { x: -inp.missileThreatVel.x, y: -inp.missileThreatVel.y, z: 0 }
        : inp.missileThreatPos ? sub(inp.missileThreatPos, st.pos) : toPlayer;
      const sliceHdg = Math.atan2(sliceRef.x, sliceRef.y) + st.breakSign * (Math.PI * 0.5);
      const localGnd = Math.max(inp.groundAt(st.pos.x, st.pos.y), 0);
      targetPos = {
        x: st.pos.x + Math.sin(sliceHdg) * 3_500,
        y: st.pos.y + Math.cos(sliceHdg) * 3_500,
        z: Math.max(localGnd + 120, st.pos.z - 700),
      };
      // Chop out of reheat during terminal IR flare break so flares aren't overpowered by glowing afterburners
      throttle = (isIr && inp.hasFlares) ? 0.35 : 1.0;
      desiredMaxG = spec.maxG;
    }
    // Against a radar, put a hill in the way if there is one close by (looked for once a second).
    const radarThreat = inp.missileThreatIsSam || !isIr;
    const emitter = (inp.missileThreatIsSam ? inp.samEmitterPos : null) ?? inp.missileThreatPos ?? null;
    if (radarThreat && emitter && st.pos.z - Math.max(0, inp.groundAt(st.pos.x, st.pos.y)) < MASK_BELOW_AGL_M) {
      if (!st.mask || st.mask.ageS > 1) st.mask = { pos: maskingPoint(st.pos, emitter, inp.groundAt, st.breakSign), ageS: 0 };
      st.mask.ageS += dt;
      if (st.mask.pos) targetPos = st.mask.pos;
    }
  } else if (st.mode === 'extend') {
    // Hit-and-run supersonic extension away from target to reset BVR/slash geometry (never slow down into a turnfight!)
    const awayHdg = Math.atan2(-toPlayer.x, -toPlayer.y);
    targetPos = {
      x: st.pos.x + Math.sin(awayHdg) * 18_000,
      y: st.pos.y + Math.cos(awayHdg) * 18_000,
      z: Math.max(spec.patrolAltM ?? 5500, st.pos.z + (doctrine === 'escort-bnz' ? 1200 : 600)),
    };
    // With an enemy close behind, climbing only lets him catch up: down and flat out instead.
    if (style.snapUp && hasTarget && distToPlayer < CHASED_M) {
      targetPos.x = st.pos.x + Math.sin(awayHdg) * 5_000;
      targetPos.y = st.pos.y + Math.cos(awayHdg) * 5_000;
      targetPos.z = Math.max(Math.max(0, inp.groundAt(targetPos.x, targetPos.y)) + floorAgl, st.pos.z - 1_200);
    }
    throttle = 1.0;
    desiredMaxG = 3.2;
  } else if (st.mode === 'rtb') {
    const rtb = st.rtbPos ?? st.homePos;
    targetPos = { x: rtb.x, y: rtb.y, z: 2200 };
    throttle = 0.74;
    desiredMaxG = 2.4;
    // Going home with an enemy fighter still near: low as well as fast.
    if (style.snapUp && hasTarget && distToPlayer < FULL_POWER_RANGE_M && Math.hypot(rtb.x - st.pos.x, rtb.y - st.pos.y) > 5_000) {
      const h = Math.atan2(rtb.x - st.pos.x, rtb.y - st.pos.y);
      const x = st.pos.x + Math.sin(h) * 5_000;
      const y = st.pos.y + Math.cos(h) * 5_000;
      targetPos = { x, y, z: Math.max(Math.max(0, inp.groundAt(x, y)) + floorAgl, st.pos.z - 1_200) };
    }
  } else if (st.mode === 'cap' && st.escortPlayer && inp.escortAnchorPos && inp.escortAnchorVel
    && Math.hypot(inp.escortAnchorVel.x, inp.escortAnchorVel.y) > 110) {
    // Escort station on a moving aircraft: just behind and well above it, weaving from side to side to stay near its speed.
    const av = inp.escortAnchorVel;
    const aSpd = Math.hypot(av.x, av.y);
    const ux = av.x / aSpd;
    const uy = av.y / aSpd;
    st.weaveRad = (st.weaveRad ?? 0) + dt * ((2 * Math.PI) / ESCORT_WEAVE_PERIOD_S);
    const side = Math.sin(st.weaveRad) * ESCORT_WEAVE_M;
    const stationX = inp.escortAnchorPos.x - ux * ESCORT_TRAIL_M;
    const stationY = inp.escortAnchorPos.y - uy * ESCORT_TRAIL_M;
    const alongM = (stationX - st.pos.x) * ux + (stationY - st.pos.y) * uy;
    const offM = Math.hypot(stationX - st.pos.x, stationY - st.pos.y);
    // Far off station: head for where it is going to be. Near it: fly its heading, easing onto the weave line.
    const leadM = offM > 8_000 ? clamp(offM * 0.5, 2_000, 20_000) : 5_000;
    targetPos = {
      x: stationX + ux * leadM + uy * side,
      y: stationY + uy * leadM - ux * side,
      z: clamp(inp.escortAnchorPos.z + 2200, 3000, 9500),
    };
    holdSpeedMs = clamp(aSpd + alongM * 0.02, 0.6 * atmosphere(Math.max(0, st.pos.z)).soundSpeed, aSpd + 90);
    throttle = 0.9;
    desiredMaxG = 3.0;
  } else if (st.mode === 'cap' && style.controlled && !gciVec && st.lastOrder && st.lastOrder.ageS > 0) {
    // The controller has gone quiet: fly his last order, then search round it, then go back to the patrol.
    const o = st.lastOrder;
    if (o.ageS < LAST_ORDER_S) {
      targetPos = { ...o.pos, z: Math.max(o.pos.z, floorZ) };
    } else {
      st.capAngleRad += (st.speedMs / 6000) * dt;
      targetPos = { x: o.pos.x + Math.cos(st.capAngleRad) * 6000, y: o.pos.y + Math.sin(st.capAngleRad) * 6000, z: Math.max(o.pos.z, floorZ) };
    }
    holdSpeedMs = 0.85 * atmosphere(Math.max(0, st.pos.z)).soundSpeed;
    throttle = 0.9;
    desiredMaxG = 3.0;
  } else if (st.mode === 'cap') {
    // A sweeping fighter moves his patrol out toward the last report, ahead of the rest.
    let cx = st.homePos.x;
    let cy = st.homePos.y;
    if (style.sweeps && inp.sweepToward) {
      const ex = inp.sweepToward.x - cx;
      const ey = inp.sweepToward.y - cy;
      const e = Math.hypot(ex, ey);
      if (e > 1) {
        const fwdM = Math.min(SWEEP_AHEAD_M, e * 0.5);
        cx += (ex / e) * fwdM;
        cy += (ey / e) * fwdM;
      }
    }
    const capR = st.escortPlayer ? 11_000 : st.carrierTethered ? 12_000 : (doctrine === 'bvr-barrier' ? 35_000 : 20_000);
    st.capAngleRad += (st.speedMs / capR) * dt;
    const capZ = st.escortPlayer
      ? clamp(st.homePos.z + 2200, 4500, 9500)
      : (spec.patrolAltM ?? (st.carrierTethered ? 3500 : 5000));
    targetPos = {
      x: cx + Math.cos(st.capAngleRad) * capR,
      y: cy + Math.sin(st.capAngleRad) * capR,
      z: capZ,
    };
    throttle = 0.72;
    desiredMaxG = 2.2;
  } else if (st.mode === 'intercept') {
    // Holding STT illumination for an in-flight SARH missile: fly an F-pole crank (~26 deg offset within radar gimbal) to slow closure!
    if (st.illuminating) {
      const targetBrg = Math.atan2(toPlayer.x, toPlayer.y);
      const crankOffset = distToPlayer > 8_000 ? st.breakSign * (26 * DEG) : 0;
      const crankHdg = targetBrg + crankOffset;
      const aimDist = Math.max(6_000, distToPlayer * 0.65);
      targetPos = {
        x: st.pos.x + Math.sin(crankHdg) * aimDist,
        y: st.pos.y + Math.cos(crankHdg) * aimDist,
        z: clamp(doctrine === 'bvr-barrier' ? Math.max(7500, inp.playerPos.z + 1500) : inp.playerPos.z + 600, Math.max(500, floorZ), 12_000),
      };
      throttle = 0.92;
      desiredMaxG = 3.0;
    } else if (gciVec && !visualDetected && !radarDetected && !irstDetected) {
      targetPos = {
        x: gciVec.interceptPos.x,
        y: gciVec.interceptPos.y,
        z: gciVec.coarse ? (gciVec.searchAltM ?? gciVec.interceptPos.z) : gciVec.interceptPos.z,
      };
      throttle = 1.0;
      desiredMaxG = 4.2;
    } else if (doctrine === 'escort-bnz' && distToPlayer > 4_000) {
      // RAF Lightning F.6 2-ship distraction & Grinder: lead baits high outside 36 km to draw Soviet locks; wing splits to opposite low flank
      const tSpd = length(inp.playerVel);
      const tvx = tSpd > 10 ? inp.playerVel.x / tSpd : 0;
      const tvy = tSpd > 10 ? inp.playerVel.y / tSpd : 1;
      const leadT = clamp(distToPlayer / Math.max(st.speedMs * 1.35, 320), 0.8, 12);
      const behind = clamp(distToPlayer * 0.12, 900, 2_200);
      const isBaitLead = inp.pairRole === 'lead' && inp.playerBvrArmed && !inp.spikeFrom && distToPlayer > DRAG_M && distToPlayer <= 58_000;
      const isGrinderWing = inp.pairRole === 'wing' && (inp.mateDragging || inp.mateSpiked || inp.mateDefensive) && distToPlayer > SNAP_UP_M;
      if (isGrinderWing) {
        const toB = normalize(toPlayer);
        const sideSign = -st.breakSign;
        const flankX = inp.playerPos.x + (-toB.y * sideSign) * clamp(distToPlayer * 0.30, 3_000, 9_500);
        const flankY = inp.playerPos.y + (toB.x * sideSign) * clamp(distToPlayer * 0.30, 3_000, 9_500);
        targetPos = { x: flankX, y: flankY, z: Math.max(floorZ + 90, inp.groundAt(flankX, flankY) + 160) };
      } else {
        targetPos = {
          x: inp.playerPos.x + inp.playerVel.x * leadT * 0.55 - tvx * behind,
          y: inp.playerPos.y + inp.playerVel.y * leadT * 0.55 - tvy * behind,
          z: isBaitLead
            ? clamp(Math.max(4_600, st.homePos.z + 1800), floorZ, 6_200)
            : clamp(inp.playerPos.z + (distToPlayer > 10_000 ? 1200 : 350), floorZ, 12_500),
        };
      }
      throttle = 1.0;
      desiredMaxG = 4.6;
    } else if (!style.snapUp && inp.mateDefensive && !st.illuminating && !inp.sarhMissileInFlight && distToPlayer > 5_000) {
      // 2-ship Drag-and-Bag: partner presses aggressively while defensive mate draws the target's nose & fire
      const leadT = clamp(distToPlayer / Math.max(st.speedMs * 1.45, 250), 0.5, 14);
      targetPos = {
        x: inp.playerPos.x + inp.playerVel.x * leadT * 0.72,
        y: inp.playerPos.y + inp.playerVel.y * leadT * 0.72,
        z: clamp(inp.playerPos.z + 400, floorZ, 12_500),
      };
      throttle = 1.0;
      desiredMaxG = 5.2;
    } else {
      const leadT = clamp(distToPlayer / Math.max(st.speedMs * 1.4, 240), 0.5, 18);
      targetPos = {
        x: inp.playerPos.x + inp.playerVel.x * leadT * 0.65,
        y: inp.playerPos.y + inp.playerVel.y * leadT * 0.65,
        z: clamp(doctrine === 'bvr-barrier' ? Math.max(8000, inp.playerPos.z + 1800) : inp.playerPos.z + (distToPlayer > 3_000 ? 350 : 60), floorZ, 12_500),
      };
      throttle = 1.0;
      desiredMaxG = doctrine === 'bvr-barrier' ? 3.2 : 4.5;
    }
  } else {
    const cornerMs = stallSpeedMs(st.airframe.spec, st.airframe.sim.state.data.massKg, st.pos.z) * Math.sqrt(spec.maxG);
    const chase = pursuit({ pos: st.pos, vel: st.vel, targetPos: inp.playerPos, targetVel: inp.playerVel, gunMuzzleMs: spec.gunMuzzleMs, cornerMs });
    targetPos = { x: chase.aim.x, y: chase.aim.y, z: clamp(chase.aim.z, floorZ, 10_500) };
    throttle = 1.0;
    // Below corner speed a hard pull only bleeds more of it away.
    desiredMaxG = spec.maxG * clamp(inp.skill, 0.75, 1.05) * (chase.easeG ? 0.75 : 1);
  }

  // Against radar missiles that outrange his own: side-on and low to break a lock, low all the way in, then up from underneath.
  let dragging = false;
  if (style.snapUp && st.mode === 'intercept') {
    if (inp.spikeFrom && length(sub(inp.spikeFrom, st.pos)) > BEAM_MIN_M) {
      const brg = Math.atan2(inp.spikeFrom.x - st.pos.x, inp.spikeFrom.y - st.pos.y);
      const side = st.beam?.side ?? (Math.abs(Math.sin(st.headingRad - brg)) < 0.5 ? st.breakSign : Math.sin(st.headingRad - brg) >= 0 ? 1 : -1);
      st.beam = { from: { ...inp.spikeFrom }, side, leftS: BEAM_HOLD_S };
    } else if (st.beam) {
      st.beam.leftS -= dt;
      if (st.beam.leftS <= 0) st.beam = null;
    }
    const over = (x: number, y: number) => Math.max(0, inp.groundAt(x, y)) + floorAgl;
    const headOnBvr = distToPlayer < 26_000 && threatens(st.pos, inp.playerPos, inp.playerVel, 26_000, 38);
    if (inp.playerBvrArmed && (inp.playerDogfighter || headOnBvr)
      && (distToPlayer < DRAG_M || (inp.spikeFrom && threatens(st.pos, inp.playerPos, inp.playerVel, DRAG_LOCKED_M, 30)))) st.dragS = DRAG_HOLD_S;
    else st.dragS = Math.max(0, (st.dragS ?? 0) - dt);
    if (st.dragS > 0) {
      // Drag bandits AWAY from the TSR-2's flight corridor so escorts never lead interceptors back onto their charge
      let dragHdg = Math.atan2(st.pos.x - inp.playerPos.x, st.pos.y - inp.playerPos.y);
      if (inp.escortAnchorPos) {
        const fromChargeHdg = Math.atan2(st.pos.x - inp.escortAnchorPos.x, st.pos.y - inp.escortAnchorPos.y);
        const turnAway = Math.atan2(Math.sin(fromChargeHdg - dragHdg), Math.cos(fromChargeHdg - dragHdg));
        dragHdg += clamp(turnAway * 0.45, -28 * DEG, 28 * DEG);
      }
      const x = st.pos.x + Math.sin(dragHdg) * 5_500;
      const y = st.pos.y + Math.cos(dragHdg) * 5_500;
      targetPos = { x, y, z: Math.max(over(x, y), st.pos.z - DIVE_M) };
      desiredMaxG = 5.2;
      dragging = true;
    } else if (st.beam) {
      const h = Math.atan2(st.beam.from.x - st.pos.x, st.beam.from.y - st.pos.y) + st.beam.side * (Math.PI / 2);
      const x = st.pos.x + Math.sin(h) * 5_000;
      const y = st.pos.y + Math.cos(h) * 5_000;
      targetPos = { x, y, z: Math.max(over(x, y), st.pos.z - DIVE_M) };
      desiredMaxG = 5;
    } else if (inp.playerBvrArmed && Math.hypot(toPlayer.x, toPlayer.y) > SNAP_UP_M) {
      // The near end of the line to him, so that he gets down quickly instead of drifting down all the way there.
      const h = Math.atan2(targetPos.x - st.pos.x, targetPos.y - st.pos.y);
      const x = st.pos.x + Math.sin(h) * 5_000;
      const y = st.pos.y + Math.cos(h) * 5_000;
      targetPos = { x, y, z: Math.max(over(x, y), st.pos.z - DIVE_M) };
    }
  } else {
    st.beam = null;
    st.dragS = 0;
  }

  // Two-ship BVR bracket / pincer: wingman swings to opposite flank in BVR so the target cannot notch both shooters at once.
  if (!style.snapUp && !dragging && st.mode === 'intercept' && !st.illuminating && distToPlayer > 14_000 && distToPlayer < 55_000
    && (inp.pairSupport || inp.pairRole === 'wing') && distToPlayer > 0) {
    const ux = toPlayer.x / distToPlayer;
    const uy = toPlayer.y / distToPlayer;
    const sideSign = inp.pairRole === 'wing' ? -st.breakSign : st.breakSign;
    const off = clamp(distToPlayer * 0.34, 3_500, 11_000) * sideSign;
    targetPos = {
      x: targetPos.x + uy * off,
      y: targetPos.y - ux * off,
      z: clamp(targetPos.z + (inp.pairRole === 'wing' ? -900 : 400), floorZ, 12_500),
    };
  } else if (inp.pairSupport && !dragging && st.mode === 'intercept' && !st.illuminating && distToPlayer > 4_000 && distToPlayer < 30_000) {
    const ux = toPlayer.x / distToPlayer;
    const uy = toPlayer.y / distToPlayer;
    const off = Math.min(3_000, distToPlayer * 0.3) * st.breakSign;
    targetPos = { x: targetPos.x + uy * off, y: targetPos.y - ux * off, z: targetPos.z };
  }

  if (st.mode !== 'defensive' && inp.aaaThreatPos) {
    const ax = st.pos.x - inp.aaaThreatPos.x;
    const ay = st.pos.y - inp.aaaThreatPos.y;
    const dAaa = Math.hypot(ax, ay);
    if (dAaa <= 3_800 && st.pos.z - inp.aaaThreatPos.z < 2_400) {
      const ux = dAaa > 1 ? ax / dAaa : Math.cos(st.headingRad) * st.breakSign;
      const uy = dAaa > 1 ? ay / dAaa : -Math.sin(st.headingRad) * st.breakSign;
      targetPos = {
        x: targetPos.x + ux * 1_800,
        y: targetPos.y + uy * 1_800,
        z: Math.max(targetPos.z, inp.aaaThreatPos.z + 1_800),
      };
    }
  }

  if (st.mode !== 'defensive' && inp.samThreatZones && inp.samThreatZones.length > 0) {
    targetPos = avoidSamThreatRings(st.pos, targetPos, inp.samThreatZones, inp.groundAt, { bufferM: 3_500, headingRad: st.headingRad });
  }

  // ---- 3. Flight: the aeroplane's own flight model, with the pilot's hands on it ----
  const soundMs = atmosphere(Math.max(0, st.pos.z)).soundSpeed;
  const patrolMs = (spec.patrolMach ?? 0.72) * soundMs;
  const [mLow, mHigh] = spec.interceptMach ?? [0.92, 1.3];
  const closingMs = (mLow + (mHigh - mLow) * clamp((st.pos.z - 2000) / 7000, 0, 1)) * soundMs;
  if (holdSpeedMs === null) {
    if (st.disorientedS > 0 || st.mode === 'cap' || st.mode === 'rtb') {
      holdSpeedMs = patrolMs;
    } else if (st.mode === 'intercept') {
      // Far from what it is going to, it cruises fast; the throttles go fully forward only when close.
      const goal = gciVec && !visualDetected && !radarDetected && !irstDetected ? gciVec.interceptPos : inp.playerPos;
      const goalM = Math.hypot(goal.x - st.pos.x, goal.y - st.pos.y);
      if (st.illuminating || goalM > FULL_POWER_RANGE_M) holdSpeedMs = closingMs;
    }
  }
  // Leaving with an enemy still close: flat out, not at cruise.
  const fleeing = st.mode === 'rtb' && (Boolean(st.leaving) || style.snapUp) && hasTarget && distToPlayer < FULL_POWER_RANGE_M;
  if (st.mode === 'defensive' || fleeing || dragging) holdSpeedMs = null;
  const hard = st.mode === 'intercept' || st.mode === 'dogfight' || st.mode === 'extend' || st.mode === 'defensive';
  let aim = targetPos;
  if (thrustFrac <= 0) {
    // No engines: glide on the present heading. Fast, it holds its height and lets the speed bleed off; slow, it puts the nose down.
    const glideMs = 1.6 * stallSpeedMs(st.airframe.spec, st.airframe.sim.state.data.massKg, st.pos.z);
    const dropM = st.speedMs > glideMs ? 0 : 600;
    aim = { x: st.pos.x + Math.sin(st.headingRad) * 5_000, y: st.pos.y + Math.cos(st.headingRad) * 5_000, z: st.pos.z - dropM };
  }
  flyAiAirframe(
    st.airframe,
    st,
    {
      aim,
      maxG: Math.min(desiredMaxG, spec.maxG),
      speedMs: thrustFrac <= 0 ? null : holdSpeedMs,
      // Throttled back to hide from a heat seeker: well out of reheat. Anything else asked for flat out means full reheat.
      power: throttle < 0.5 ? FLARE_DEFENCE_POWER : 2,
      hard,
      floorM: st.mode === 'defensive' ? 60 : Math.max(60, floorAgl - 15),
      mayInvert: (st.mode === 'intercept' || st.mode === 'dogfight') && !st.illuminating && inp.skill >= 0.9,
    },
    fx,
    inp.groundAt,
    dt,
  );
  st.crashed = st.airframe.crashed;
  // Where the nose points: what the missiles, the gun and the radar look along.
  const fwd = qRotate(st.q, { x: 1, y: 0, z: 0 });

  // ---- 4. Weapons Employment (High-Pk Dynamic WEZ + Seeker/LOS Gating + Mixed-Pair Salvo + Relative-Vel Cannon) ----
  if ((st.mode === 'intercept' || st.mode === 'dogfight') && inp.hostilitiesOpen && hasTarget && st.disorientedS <= 0 && !severelyHurt) {
    const skillScale = clamp(inp.skill, 0.75, 1.2);
    const losClear = !inp.los || lineOfSight(inp.los, st.pos, inp.playerPos, { k: K_OPTICAL }).clear;

    // A controlled pilot under a working controller waits to be told to fire. Without one, or close in a turning fight, he decides.
    const underControl = style.controlled && gciVec !== null && !coarseGci && st.mode === 'intercept';
    const shotRangeM = Math.max((spec.bvrMaxRangeM ?? 0) * style.bvrRangeFrac, IR_ORDER_RANGE_M);
    if (underControl && liveSensorTrack && distToPlayer <= shotRangeM) st.fireOrderS = Math.min(30, (st.fireOrderS ?? 0) + dt);
    else st.fireOrderS = 0;
    const clearedToFire = !underControl || (st.fireOrderS ?? 0) >= FIRE_ORDER_S / skillScale;

    // 4a. Medium/Long-Range SARH BVR Shot (R-24R / R-27R / R-33): requires steady radar lock, high-Pk WEZ, low G, and clear lane!
    if (
      bvrOp
      && clearedToFire
      && st.bvrMissilesLeft > 0
      && spec.bvrWeaponId
      && st.radarLocked
      && !inp.sarhMissileInFlight
      && st.missileCooldownS <= 0
      && st.extendTimerS <= 0
      && !inp.friendlyInFireCone
      && !inp.alliedMissileClosing
      && (st.shotAcquireS ?? 0) >= 1.1 / skillScale
    ) {
      const sarhWez = evaluateMissileWez({
        weaponId: spec.bvrWeaponId,
        weaponSpec: inp.bvrWeaponSpec,
        isSarh: true,
        shooterPos: st.pos,
        shooterVel: st.vel,
        shooterFwd: fwd,
        shooterG: st.lastG,
        targetPos: inp.playerPos,
        targetVel: inp.playerVel,
        targetInReheat: inp.playerInReheat,
      });
      if (
        sarhWez.inEnvelope
        && sarhWez.pkScore >= 0.45
        && distToPlayer >= (spec.bvrMinRangeM ?? sarhWez.rMinM)
        && distToPlayer <= Math.min(spec.bvrMaxRangeM ?? sarhWez.rMaxM, sarhWez.rMaxM) * style.bvrRangeFrac
      ) {
        st.bvrMissilesLeft--;
        st.firedSincePass = true;
        st.missileCooldownS = 12.0 / skillScale;
        st.illuminating = true;
        out.launchMissile = true;
        out.launchWeaponId = spec.bvrWeaponId;
        // Soviet 1980s Mixed-Pair Salvo Doctrine: queue complementary IR missile ~2.4 s behind the SARH shot (expires in 6.5 s).
        if (spec.mixedSalvoDoctrine && irOp && st.missilesLeft > 0) {
          st.salvoFollowupS = 2.4;
          st.salvoExpireS = 6.5;
          st.salvoWeaponId = spec.missileWeaponId;
        }
      }
    }

    // 4b. Close-In IR Shot (R-60M / R-73 / Red Top / AIM-9L) — requires real LOS/seeker track and high-Pk dynamic IR WEZ!
    const salvoReady = Boolean(irOp && st.salvoWeaponId && st.salvoFollowupS <= 0 && st.missilesLeft > 0);
    if (
      !out.launchMissile
      && (clearedToFire || salvoReady)
      && irOp
      && st.missilesLeft > 0
      && (st.missileCooldownS <= 0 || salvoReady)
      && losClear
      && inp.irSeekerReady !== false
      && !inp.friendlyInFireCone
      && (salvoReady || !inp.alliedMissileClosing)
      && (salvoReady || (st.shotAcquireS ?? 0) >= 0.35 / skillScale)
    ) {
      const wid = salvoReady ? st.salvoWeaponId! : spec.missileWeaponId;
      const irWez = evaluateMissileWez({
        weaponId: wid,
        weaponSpec: inp.irWeaponSpec,
        isSarh: false,
        shooterPos: st.pos,
        shooterVel: st.vel,
        shooterFwd: fwd,
        shooterG: st.lastG,
        targetPos: inp.playerPos,
        targetVel: inp.playerVel,
        targetInReheat: inp.playerInReheat,
        salvoFollowup: salvoReady,
      });
      if (
        (visualDetected || st.irstLocked || st.radarLocked || st.mode === 'dogfight')
        && irWez.inEnvelope
        && (salvoReady || irWez.pkScore >= 0.38)
      ) {
        st.missilesLeft--;
        st.firedSincePass = true;
        st.salvoWeaponId = null;
        st.salvoFollowupS = 0;
        st.salvoExpireS = 0;
        st.missileCooldownS = 9.0 / skillScale;
        out.launchMissile = true;
        out.launchWeaponId = wid;
      }
    }

    // 4c. Internal / Pod Cannon (180..720 m, clear LOS & friendly lane, proper relative-velocity lead with smoothed target velocity!)
    const canGun = gunOp && liveSensorTrack && (st.mode === 'dogfight' || doctrine === 'escort-bnz' || doctrine === 'slash-intercept');
    if (canGun && st.gunRoundsLeft > 0 && distToPlayer <= 720 && distToPlayer >= 180 && losClear && !inp.friendlyInFireCone && st.lastG <= 6.2) {
      if (!st.estTargetVel) {
        st.estTargetVel = { ...inp.playerVel };
      } else {
        const tau = 0.25 / skillScale;
        const alpha = Math.min(1, dt / tau);
        st.estTargetVel = {
          x: st.estTargetVel.x + (inp.playerVel.x - st.estTargetVel.x) * alpha,
          y: st.estTargetVel.y + (inp.playerVel.y - st.estTargetVel.y) * alpha,
          z: st.estTargetVel.z + (inp.playerVel.z - st.estTargetVel.z) * alpha,
        };
      }
      const relVel = sub(st.estTargetVel, st.vel);
      let tof = distToPlayer / spec.gunMuzzleMs;
      let aimPt: Vec3 = inp.playerPos;
      for (let k = 0; k < 3; k++) {
        aimPt = {
          x: inp.playerPos.x + relVel.x * tof,
          y: inp.playerPos.y + relVel.y * tof,
          z: inp.playerPos.z + relVel.z * tof + 0.5 * G0 * tof * tof,
        };
        tof = length(sub(aimPt, st.pos)) / spec.gunMuzzleMs;
      }
      const aimDir = normalize(sub(aimPt, st.pos));
      const aimOffDeg = (Math.acos(clamp(fwd.x * aimDir.x + fwd.y * aimDir.y + fwd.z * aimDir.z, -1, 1)) * 180) / Math.PI;
      if (aimOffDeg <= 5.5 && st.gunBurstLeftS <= 0 && st.gunCooldownS <= 0) {
        st.gunBurstLeftS = 0.55;
        st.gunCooldownS = 1.6;
        out.gunBurstStarted = true;
        st.firedSincePass = true;
      }
      if (st.gunBurstLeftS > 0 && aimOffDeg <= 8.0) {
        st.gunBurstLeftS -= dt;
        st.gunAccS += dt;
        const stepS = 0.065;
        while (st.gunAccS >= stepS && st.gunRoundsLeft > 0) {
          st.gunAccS -= stepS;
          st.gunRoundsLeft = Math.max(0, st.gunRoundsLeft - 2);
          const jitter = 0.010 / skillScale;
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
    } else if (st.gunBurstLeftS > 0) {
      st.gunBurstLeftS = Math.max(0, st.gunBurstLeftS - dt);
    }
  }

  return out;
}
