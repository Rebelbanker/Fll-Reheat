import { DEG, G0, add, clamp, cross, dot, length, normalize, qRotateInv, scale, sub, type Quat, type Vec3 } from '../vec';
import { K_OPTICAL, K_RADAR, lineOfSight, type LosTerrain } from '../sensors/lineOfSight';
import { chaffCorridorAttenuation, daylightVisualFactor, observeFlare, observeHeat, observeRadar, type SensedObject, type SensorEnvironment } from '../sensors/observe';
import { jammingLossDb } from '../sensors/jamming';
import { transmission } from '../sensors/transmission';
import { effectiveIrDecoyRejection } from '../sensors/seeker';
import type { DamageSpec, WarheadSpec } from './damage';
import { segmentIntersectsBox } from './combatGuidance';
import { closestApproach, newMissileFlight, pnCommand, stepMissileFlight, type MissileFlightState } from './missileFlight';
import { isMobileSamType, scheduleMobileSamScoot, type GroundTarget } from './groundTargets';
import { NAVAL_RADAR_SPECS } from './navalRadar';
import { sovietBranchForGroundType, type SovietBranch } from './sovietIads';
import type { Rng } from '../battle/rng';
import type { Decoy } from '../countermeasures';
import {
  type SamSystemSpec, type SamDefectKind, SAM_CATALOG, NATO_SAM_CATALOG, SAM_TRACK_RANGE_FACTOR, JAM_SPOILS_DB, steadyChaff,
  JAM_FULL_CHAFF_DB, VLS_TIP_START_S, VLS_TIP_RATE_DEG_S,
} from './samCatalog';

// Moved to their own files; still offered here for the code that asks this file for them.
export {
  type SamGuidanceMode, type SamDefectKind, type SamLoftSpec, type SamReliabilitySpec, type SamOpticalBackupSpec, type SamSystemSpec,
  samSpecOf, samReachM, isSilentSam, fillSamCatalog, SAM_TRACK_RANGE_FACTOR, SAM_CATALOG, NATO_SAM_CATALOG,
} from './samCatalog';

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
  | { kind: 'samHit'; time: number; missileId: string; targetId?: string; systemName: string; pos: Vec3; vel?: Vec3; damage: number; rel?: Vec3; warhead: WarheadSpec; contactFuzed?: boolean }
  | { kind: 'samMiss'; time: number; missileId: string; targetId?: string; systemName: string; pos: Vec3; reason: string; defect?: SamDefectKind };

export type FriendlySamEvent =
  | { kind: 'natoSamLaunch'; time: number; missileId: string; shooterUid: string; systemName: string; targetId: string; pos: Vec3 }
  | { kind: 'natoSamHit'; time: number; missileId: string; systemName: string; targetId: string; pos: Vec3; vel?: Vec3; damage: number; rel?: Vec3; warhead: WarheadSpec; contactFuzed?: boolean };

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
   * Suppress a single hostile SAM or warship fire-control radar (plus its supporting FCR within 3.5 km) until `nowS + durationS`.
   * Returns true if the site was suppressed.
   */
  suppressSite(
    uid: string,
    nowS: number,
    durationS: number,
    ground: ReadonlyArray<GroundTarget>,
  ): boolean {
    const g = ground.find((x) => x.uid === uid && !x.destroyed && !x.burning && !x.withdrawing && x.type.faction !== 'nato');
    if (!g) return false;
    const baseSpec = SAM_CATALOG[g.type.id];
    if (!baseSpec || baseSpec.guidanceMode === 'ir') return false;
    const until = nowS + Math.max(10, durationS);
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
        suppressedUntilS: until,
      };
      this.sites.set(g.uid, st);
    } else {
      st.suppressedUntilS = Math.max(st.suppressedUntilS ?? 0, until);
      st.lockS = 0;
      st.locking = false;
      st.lockedTargetId = null;
      st.salvoQueued = 0;
      st.salvoTargetId = null;
    }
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
    return true;
  }

  /**
   * Suppress hostile SAM & warship fire-control radars within `radiusM` of `(centerX, centerY)` until `nowS + durationS`.
   */
  suppressArea(
    centerX: number,
    centerY: number,
    radiusM: number,
    nowS: number,
    durationS: number,
    ground: ReadonlyArray<GroundTarget>,
  ): { suppressedCount: number; suppressedNames: string[] } {
    const suppressedNames: string[] = [];
    for (const g of ground) {
      if (Math.hypot(g.pos.x - centerX, g.pos.y - centerY) > radiusM) continue;
      if (this.suppressSite(g.uid, nowS, durationS, ground)) {
        suppressedNames.push(SAM_CATALOG[g.type.id]!.name);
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
   * Model Soviet SAM operators detecting incoming anti-radiation missiles (BAe ALARM) inside scaled radar range
   * and executing defensive EMCON radar blink (~55% probability per ARM exposure window for 30-42 s).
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

      const rdrPos = this.radarOriginOf(g, baseSpec, ground);
      const detectRangeM = Math.min(40_000, Math.max(24_000, (baseSpec.radar.refRangeM ?? 28_000) * 0.62));
      let closingArm = false;
      for (const arm of armMissiles) {
        const toSite = sub(rdrPos, arm.pos);
        const dist = length(toSite);
        if (dist > detectRangeM || dist < 100) continue;
        if (
          dot(scale(toSite, 1 / dist), normalize(arm.vel)) > 0.5
          && (!los || lineOfSight(los, { x: rdrPos.x, y: rdrPos.y, z: rdrPos.z + Math.max(4, g.type.sizeM[2]) }, arm.pos, { k: K_RADAR }).clear)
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
          st.iffHesitating = false;
          st.armDetectS = 0;
          this.suppressSite(g.uid, timeS, 30 + rng.next() * 12, ground);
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

        // A ship with a close-in system (the Kiev's Osa-M) turns to it when a low jet comes within its reach and nothing higher needs the big missiles.
        const closeIn = baseSpec.closeIn;
        let useCloseIn = false;
        if (closeIn) {
          let hasLowClose = false;
          let hasHighPriority = this.missiles.some((m) => !m.done && m.shooterUid === g.uid && m.spec.id === baseSpec.id);
          const closeTrackRangeM = closeIn.spec.maxRangeM * SAM_TRACK_RANGE_FACTOR;
          const stExisting = this.sites.get(g.uid);
          const existingId = stExisting?.lockedTargetId ?? stExisting?.engagedTargetId ?? null;
          for (const cand of candidates) {
            const dCand = length(sub(cand.obj.pos, origin));
            const candGnd = env.los
              ? Math.max(env.los.heightAt(cand.obj.pos.x, cand.obj.pos.y), 0)
              : Math.max(groundAt(cand.obj.pos.x, cand.obj.pos.y), 0);
            const candAgl = Math.max(0, cand.obj.pos.z - candGnd);
            if (candAgl < closeIn.belowAglM && dCand <= closeTrackRangeM) hasLowClose = true;
            if (candAgl >= closeIn.belowAglM && cand.obj.pos.z <= baseSpec.maxAltM && (dCand <= baseSpec.maxRangeM || cand.id === existingId)) {
              hasHighPriority = true;
            }
          }
          useCloseIn = hasLowClose && !hasHighPriority;
        }
        const spec = closeIn && useCloseIn ? closeIn.spec : baseSpec;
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

          if (natoIadsCtx?.onOpticalSpot && spec.opticalBackup) {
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
