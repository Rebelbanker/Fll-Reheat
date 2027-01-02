// What an AI fighter is (its specification) and what its crew can detect: radar, infrared, eyes, warning receiver.

import type { AircraftSpec } from '../aircraft';
import { registeredAircraftSpec } from '../aircraftRegistry';
import { trailSightFactor } from '../contrails';
import { attitudeFromEuler, bodyAxes } from '../attitude';
import { K_OPTICAL, K_RADAR, horizonDistanceM, lineOfSight, type LosTerrain } from '../sensors/lineOfSight';
import { chaffCorridorAttenuation, daylightVisualFactor, visualSizeFactor } from '../sensors/observe';
import { transmission, type AtmosphereField } from '../sensors/transmission';
import { jammingLossDb } from '../sensors/jamming';
import type { Decoy } from '../countermeasures';
import { DEG, clamp, cross, dot, length, normalize, qRotateInv, scale, sub, type Quat, type Vec3 } from '../vec';
import { aircraftHasRwr } from './aiCrewCm';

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

const fighterAiRegistry = new Map<string, FighterAiSpec>();

/** Build a runtime `FighterAiSpec` directly from a loaded `AircraftSpec`'s modular `ai.json` + `avionics.json`. */
export function fighterAiSpecFromAircraft(spec: AircraftSpec): FighterAiSpec | null {
  const f = spec.ai?.fighter;
  if (!f) return null;
  const r = spec.avionics?.radar;
  let radar: FighterRadarSpec | null = null;
  if (r) {
    const { player: _player, ...aiRadar } = r;
    radar = aiRadar;
  }
  return {
    aircraftId: spec.id,
    ...f,
    missileWeaponId: f.missileWeaponId ?? '',
    radar,
    irst: spec.avionics?.irst ? { ...spec.avionics.irst } : null,
  };
}

/** Register or override a fighter AI specification (hydrated automatically from modular aircraft folders, or overridden by expansion packs/tests). */
export function registerFighterAiSpec(spec: FighterAiSpec): void {
  if (!spec.aircraftId) return;
  fighterAiRegistry.set(spec.aircraftId, spec);
}

export function unregisterFighterAiSpec(aircraftId: string): void {
  fighterAiRegistry.delete(aircraftId);
}

export function fighterAiSpecFor(aircraftId: string): FighterAiSpec | null {
  const direct = fighterAiRegistry.get(aircraftId);
  if (direct) return direct;
  const ac = registeredAircraftSpec(aircraftId);
  return ac ? fighterAiSpecFromAircraft(ac) : null;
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
