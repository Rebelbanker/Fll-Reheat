import { registeredAircraftSpec } from '../aircraftRegistry';
import { DEG, clamp, dot, length, normalize, qRotateInv, scale, sub, type Vec3 } from '../vec';
import { K_RADAR, horizonDistanceM, lineOfSight } from '../sensors/lineOfSight';
import type { SensedObject, SensorEnvironment } from '../sensors/observe';
import { transmission } from '../sensors/transmission';
import { rcsAt } from '../signatures';
import type { AaaSpotReport } from './navalGuns';
import type { NavalGciVector, NavalTrackedAircraft, RadarRawDetection } from './navalRadar';

// Authentic 1986 Soviet Siloed 3-Branch Integrated Air Defense System (IADS) Command & Control (pure sim, deterministic).
// Models real organizational stovepipes and Ukraine-calibrated C2 friction:
//  - 'vmf': Northern Fleet warships (Kiev, Kirov, Slava, escorts, Yak-38M carrier CAP) — 1.5s same-ship CIC, 6s TF net
//  - 'pvo': PVO Strany / VVS airhead defense (P-37 Bar Lock, P-18 Spoon Rest, 30N6 Flap Lid, SA-10, MiG-31 APD-518, MiG-29/Su-27S/MiG-23MLD) — 8s ASURK/Lazur (3.5s MiG-31->MiG-31)
//  - 'army': PVO SV ground columns (9S18 Snow Drift, 1S91 Straight Flush, SA-11, SA-6, SA-8, ZSU-23-4) — 10s local VHF (<15 km)
//  - Cross-branch Theater HQ voice handoffs incur 32-36s latency + ±850m plotting error, causing stale GCI vectors
//    and allowing low-level Mach 1 raiders (TSR-2) to outrun inter-service warnings.
// Zero Three.js or DOM imports.

export type SovietBranch = 'vmf' | 'pvo' | 'army';

/** Map any Soviet ground/ship unit type ID in content/ground/targets.json to its owning military branch. */
export function sovietBranchForGroundType(typeId: string): SovietBranch {
  if (typeId.startsWith('ship-')) return 'vmf';
  if (
    typeId === 'ewr-bar-lock'
    || typeId === 'ewr-spoon-rest'
    || typeId === 'sa-10-radar'
    || typeId === 'sa-10-tel'
  ) {
    return 'pvo';
  }
  return 'army';
}

/** Map any Soviet fighter aircraft ID to its owning aviation command branch. */
export function sovietBranchForFighterId(aircraftId: string): SovietBranch {
  const b = registeredAircraftSpec(aircraftId)?.role?.commandBranch;
  if (b === 'vmf' || b === 'army') return b;
  return 'pvo';
}

export interface IadsRelayedTrack {
  targetId: string;
  targetName: string;
  isPlayer: boolean;
  /** Dead-reckoned tracked position at `timeS` (including relay lag drift & plotting error). */
  pos: Vec3;
  vel: Vec3;
  reportedAtS: number;
  readyAtS: number;
  sourceBranch: SovietBranch;
  targetBranch: SovietBranch;
  sourceUid: string;
  sourceName: string;
  radarName: string;
  sourcePos: Vec3;
  errorM: number;
  fresh: boolean;
  isCrossBranch: boolean;
  /** True when originated from a brief AAA / optical spot report rather than locked radar GCI. */
  coarse?: boolean;
}

interface QueuedReport {
  targetId: string;
  targetName: string;
  isPlayer: boolean;
  pos: Vec3;
  vel: Vec3;
  reportedAtS: number;
  readyAtS: number;
  sourceBranch: SovietBranch;
  targetBranch: SovietBranch;
  sourceUid: string;
  sourceName: string;
  radarName: string;
  sourcePos: Vec3;
  errorM: number;
  isCrossBranch: boolean;
  coarse?: boolean;
}

interface BranchChannelSlot {
  active: QueuedReport | null;
  pending: QueuedReport[];
}

function hashSignedPair(seedStr: string): [number, number] {
  let h = 2166136261;
  for (let i = 0; i < seedStr.length; i++) {
    h ^= seedStr.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const u1 = ((h >>> 0) % 10000) / 5000 - 1;
  const h2 = Math.imul(h ^ (h >>> 15), 2246822519);
  const u2 = ((h2 >>> 0) % 10000) / 5000 - 1;
  return [u1, u2];
}

function relayParams(
  srcBranch: SovietBranch,
  dstBranch: SovietBranch,
  radarName: string,
  sameShip: boolean,
  clutterKind: 'none' | 'sea' | 'ground' = 'none',
): { delayS: number; errorM: number; isCrossBranch: boolean } {
  if (sameShip) return { delayS: 1.0, errorM: 40, isCrossBranch: false };
  if (srcBranch !== dstBranch) {
    return {
      delayS: dstBranch === 'army' ? 36.0 : 32.0,
      errorM: 850,
      isCrossBranch: true,
    };
  }
  if (srcBranch === 'vmf') return { delayS: 6.0, errorM: 220, isCrossBranch: false };
  if (srcBranch === 'pvo') {
    if (radarName.includes('APD-518') || radarName.includes('Zaslon')) {
      return { delayS: 0.8, errorM: 120, isCrossBranch: false };
    }
    return clutterKind === 'none'
      ? { delayS: 1.5, errorM: 220, isCrossBranch: false }
      : { delayS: 8.0, errorM: 420, isCrossBranch: false };
  }
  return { delayS: 10.0, errorM: 380, isCrossBranch: false };
}

function materializeReport(r: QueuedReport, timeS: number): IadsRelayedTrack {
  const ageS = Math.max(0, timeS - r.reportedAtS);
  const [jx, jy] = hashSignedPair(`${r.sourceUid}:${r.targetId}:${r.targetBranch}:${Math.floor(r.reportedAtS)}`);
  return {
    targetId: r.targetId,
    targetName: r.targetName,
    isPlayer: r.isPlayer,
    pos: {
      x: r.pos.x + r.vel.x * ageS + jx * r.errorM,
      y: r.pos.y + r.vel.y * ageS + jy * r.errorM,
      z: Math.max(40, r.pos.z + r.vel.z * ageS),
    },
    vel: { ...r.vel },
    reportedAtS: r.reportedAtS,
    readyAtS: r.readyAtS,
    sourceBranch: r.sourceBranch,
    targetBranch: r.targetBranch,
    sourceUid: r.sourceUid,
    sourceName: r.sourceName,
    radarName: r.radarName,
    sourcePos: { ...r.sourcePos },
    errorM: r.errorM,
    fresh: r.coarse ? ageS <= 28 : ageS <= (r.isCrossBranch ? 38 : 12),
    isCrossBranch: r.isCrossBranch,
    coarse: r.coarse,
  };
}

const BRANCHES: readonly SovietBranch[] = ['vmf', 'pvo', 'army'];
const TWO_PI = Math.PI * 2;
const AWACS_SWEEP_PERIOD_S = 14.0;
const AWACS_LOOKDOWN_RANGE_M = 175_000;
const AWACS_LOOKUP_RANGE_M = 230_000;
const AWACS_NOTCH_MS = 38;

function isAzSwept(prevAz: number, delta: number, targetAz: number, tolRad: number): boolean {
  if (delta >= TWO_PI - 1e-4) return true;
  const start = ((prevAz % TWO_PI) + TWO_PI) % TWO_PI;
  const tgt = ((targetAz % TWO_PI) + TWO_PI) % TWO_PI;
  const distFwd = ((tgt - start) % TWO_PI + TWO_PI) % TWO_PI;
  return distFwd <= delta + tolRad || TWO_PI - distFwd <= tolRad;
}

export class SovietIads {
  private readonly channels = new Map<string, BranchChannelSlot>();
  private readonly sameShip = new Map<string, BranchChannelSlot>();
  private readonly awacsSweepState = new Map<string, { azRad: number; lastS: number }>();
  private readonly awacsContactSweeps = new Map<string, { hits: number; firstS: number; lastS: number }>();
  private awacsAccumS = 0;

  reset(): void {
    this.channels.clear();
    this.sameShip.clear();
    this.awacsSweepState.clear();
    this.awacsContactSweeps.clear();
    this.awacsAccumS = 0;
  }

  /** Step airborne Soviet A-50 Mainstay (Shmel-M) look-down AWACS surveillance into PVO/VVS (and HQ voice). */
  stepAwacs(
    dt: number,
    timeS: number,
    awacsUnits: ReadonlyArray<{ id: string; name: string; obj: SensedObject; alive: boolean }>,
    natoAir: ReadonlyArray<NavalTrackedAircraft>,
    env: SensorEnvironment,
    groundAt: (x: number, y: number) => number,
    forceImmediate = false,
  ): void {
    if (awacsUnits.length === 0) return;
    this.awacsAccumS += dt;
    if (!forceImmediate && this.awacsAccumS < 0.5) return;
    const sweepDt = forceImmediate ? Math.max(dt, 0.5) : this.awacsAccumS;
    this.awacsAccumS = 0;

    const liveBlue = natoAir.filter((a) => a.alive);
    if (liveBlue.length === 0) return;

    for (const aw of awacsUnits) {
      if (!aw.alive) continue;
      let sw = this.awacsSweepState.get(aw.id);
      if (!sw) {
        sw = { azRad: 0, lastS: timeS };
        this.awacsSweepState.set(aw.id, sw);
      }
      const prevAz = sw.azRad;
      const sweptDelta = (TWO_PI / AWACS_SWEEP_PERIOD_S) * sweepDt;
      sw.azRad = (prevAz + sweptDelta) % TWO_PI;
      sw.lastS = timeS;

      for (const ac of liveBlue) {
        const d = sub(ac.obj.pos, aw.obj.pos);
        const horiz = Math.hypot(d.x, d.y);
        const R = length(d);
        if (R < 500) continue;
        const gnd = Math.max(0, env.los ? env.los.heightAt(ac.obj.pos.x, ac.obj.pos.y) : groundAt(ac.obj.pos.x, ac.obj.pos.y));
        const targetAgl = Math.max(0, ac.obj.pos.z - gnd);
        if (targetAgl < 25) continue;
        const baseR = targetAgl < 3_500 ? AWACS_LOOKDOWN_RANGE_M : AWACS_LOOKUP_RANGE_M;
        const dir = normalize(d);
        let rawSigma = 5.5 + (ac.obj.storesRcsM2 ?? 0);
        if (ac.obj.signatures) {
          const toRadarBody = qRotateInv(ac.obj.q, scale(dir, -1));
          rawSigma = rcsAt(ac.obj.signatures.radar, 's', toRadarBody, {
            gearDown: ac.obj.gearDown,
            bayOpen: ac.obj.bayOpen,
            storesM2: ac.obj.storesRcsM2,
            storesProfile: ac.obj.storesRcs,
          });
        }
        const rcsScale = clamp(Math.pow(Math.max(0.5, rawSigma) / 5.5, 0.25), 0.55, 1.45);
        const trans = transmission(env.air, aw.obj.pos, ac.obj.pos, 'radar-s');
        let maxR = baseR * rcsScale * Math.sqrt(Math.max(trans.t, 1e-6));
        if (targetAgl < 180) {
          const overLand = gnd > 2;
          const mp = clamp(1 - targetAgl / 180, 0, 1);
          maxR *= 1 - (overLand ? 0.35 : 0.22) * mp * mp;
        }
        if (R > maxR) continue;
        if (horiz > horizonDistanceM(Math.max(50, aw.obj.pos.z), Math.max(20, ac.obj.pos.z), K_RADAR)) continue;
        if (env.los && !lineOfSight(env.los, aw.obj.pos, ac.obj.pos, { k: K_RADAR }).clear) continue;

        const tgtSpd = length(ac.obj.vel);
        if (targetAgl < 3_500 && tgtSpd > 40 && Math.abs(dot(ac.obj.vel, dir)) < AWACS_NOTCH_MS) continue;

        const bearingRad = Math.atan2(d.x, d.y);
        const csKey = `${aw.id}:${ac.id}`;
        let confirmed = forceImmediate;
        if (!forceImmediate) {
          const swept = isAzSwept(prevAz, sweptDelta, bearingRad, 14 * DEG);
          let cs = this.awacsContactSweeps.get(csKey);
          if (swept) {
            if (!cs || timeS - cs.lastS > AWACS_SWEEP_PERIOD_S * 2.2) {
              cs = { hits: 1, firstS: timeS, lastS: timeS };
            } else if (timeS - cs.lastS >= AWACS_SWEEP_PERIOD_S * 0.55) {
              cs = { hits: cs.hits + 1, firstS: cs.firstS, lastS: timeS };
            }
            this.awacsContactSweeps.set(csKey, cs);
          }
          const illuminated = Boolean(cs && timeS - cs.lastS <= AWACS_SWEEP_PERIOD_S * 1.15);
          confirmed = Boolean(illuminated && cs && (cs.hits >= 2 || (targetAgl >= 1_200 && cs.hits >= 1)));
        }
        if (!confirmed) continue;

        this.ingestAirborneTrack({
          sourceId: aw.id,
          sourceName: aw.name,
          radarName: 'Shmel-M AWACS',
          sourcePos: aw.obj.pos,
          sourceBranch: 'pvo',
          targetId: ac.id,
          targetName: ac.name,
          isPlayer: ac.isPlayer,
          targetPos: ac.obj.pos,
          targetVel: ac.obj.vel,
          timeS,
        });
      }
    }
  }

  private pushToSlot(map: Map<string, BranchChannelSlot>, key: string, rep: QueuedReport): void {
    let slot = map.get(key);
    if (!slot) {
      slot = { active: null, pending: [] };
      map.set(key, slot);
    }
    this.advanceSlot(slot, rep.reportedAtS);
    // Avoid flooding the queue within the same scan cadence without sliding earlier readyAtS timestamps forward
    const lastPending = slot.pending[slot.pending.length - 1];
    if (lastPending && lastPending.sourceUid === rep.sourceUid && rep.reportedAtS - lastPending.reportedAtS < 0.45) {
      return;
    }
    slot.pending.push(rep);
    if (slot.pending.length > 96) slot.pending.shift();
  }

  private advanceSlot(slot: BranchChannelSlot, timeS: number): QueuedReport | null {
    while (slot.pending.length > 0 && slot.pending[0]!.readyAtS <= timeS) {
      const next = slot.pending.shift()!;
      const activeRecentPrecision = Boolean(
        slot.active && !slot.active.coarse && next.coarse && next.reportedAtS - slot.active.reportedAtS <= 12.0,
      );
      if (!activeRecentPrecision && (!slot.active || next.reportedAtS >= slot.active.reportedAtS)) {
        slot.active = next;
      }
    }
    if (slot.active) {
      const maxAgeS = slot.active.isCrossBranch ? 45.0 : 28.0;
      if (timeS - slot.active.reportedAtS > maxAgeS) {
        slot.active = null;
      }
    }
    return slot.active;
  }

  /** Ingest raw confirmed branch-tagged radar detections from NavalRadarNetwork. */
  ingestReports(reports: ReadonlyArray<RadarRawDetection>, timeS: number): void {
    for (const r of reports) {
      if (!r.confirmed) continue;
      if (r.sourceBranch === 'vmf') {
        const fast = relayParams('vmf', 'vmf', r.radarName, true, r.clutterKind);
        this.pushToSlot(this.sameShip, `${r.targetId}:${r.sourceUid}`, {
          targetId: r.targetId,
          targetName: r.targetName,
          isPlayer: r.isPlayer,
          pos: { ...r.pos },
          vel: { ...r.vel },
          reportedAtS: timeS,
          readyAtS: timeS + fast.delayS,
          sourceBranch: 'vmf',
          targetBranch: 'vmf',
          sourceUid: r.sourceUid,
          sourceName: r.sourceName,
          radarName: r.radarName,
          sourcePos: { ...r.sourcePos },
          errorM: fast.errorM,
          isCrossBranch: false,
        });
      }
      for (const dst of BRANCHES) {
        const p = relayParams(r.sourceBranch, dst, r.radarName, false, r.clutterKind);
        this.pushToSlot(this.channels, `${r.targetId}:${dst}`, {
          targetId: r.targetId,
          targetName: r.targetName,
          isPlayer: r.isPlayer,
          pos: { ...r.pos },
          vel: { ...r.vel },
          reportedAtS: timeS,
          readyAtS: timeS + p.delayS,
          sourceBranch: r.sourceBranch,
          targetBranch: dst,
          sourceUid: r.sourceUid,
          sourceName: r.sourceName,
          radarName: r.radarName,
          sourcePos: { ...r.sourcePos },
          errorM: p.errorM,
          isCrossBranch: p.isCrossBranch,
        });
      }
    }
  }

  /** Ingest an airborne MiG-31 APD-518 Zaslon radar track into PVO/VVS (and slowly across HQ voice). */
  ingestAirborneTrack(opts: {
    sourceId: string;
    sourceName: string;
    radarName: string;
    sourcePos: Vec3;
    sourceBranch?: SovietBranch;
    targetId: string;
    targetName: string;
    isPlayer: boolean;
    targetPos: Vec3;
    targetVel: Vec3;
    timeS: number;
  }): void {
    const srcBranch: SovietBranch = opts.sourceBranch ?? 'pvo';
    for (const dst of BRANCHES) {
      const p = relayParams(srcBranch, dst, opts.radarName, false, 'none');
      this.pushToSlot(this.channels, `${opts.targetId}:${dst}`, {
        targetId: opts.targetId,
        targetName: opts.targetName,
        isPlayer: opts.isPlayer,
        pos: { ...opts.targetPos },
        vel: { ...opts.targetVel },
        reportedAtS: opts.timeS,
        readyAtS: opts.timeS + p.delayS,
        sourceBranch: srcBranch,
        targetBranch: dst,
        sourceUid: opts.sourceId,
        sourceName: opts.sourceName,
        radarName: opts.radarName,
        sourcePos: { ...opts.sourcePos },
        errorM: p.errorM,
        isCrossBranch: p.isCrossBranch,
      });
    }
  }

  /**
   * Ingest a brief visual or AAA spot report into Soviet voice channels.
   * Produces a delayed, coarse (±1,800–2,200 m) area search vector rather than a pinpoint radar lock.
   */
  ingestAaaSpotReport(spot: AaaSpotReport, timeS: number): void {
    if (spot.faction !== 'soviet') return;
    const srcBranch = sovietBranchForGroundType(spot.sourceTypeId);
    const label = spot.radarGuided ? `${spot.sourceName} AAA Radar` : `${spot.sourceName} Visual Spot`;
    for (const dst of BRANCHES) {
      const isCross = srcBranch !== dst;
      const delayS = isCross ? (dst === 'army' ? 26.0 : 24.0) : 12.0;
      const errorM = isCross ? 2_200 : 1_800;
      this.pushToSlot(this.channels, `${spot.targetId}:${dst}`, {
        targetId: spot.targetId,
        targetName: spot.isPlayer ? 'Bogey' : spot.targetId,
        isPlayer: spot.isPlayer,
        pos: { ...spot.targetPos },
        vel: { ...spot.targetVel },
        reportedAtS: timeS,
        readyAtS: timeS + delayS,
        sourceBranch: srcBranch,
        targetBranch: dst,
        sourceUid: spot.sourceUid,
        sourceName: spot.sourceName,
        radarName: label,
        sourcePos: { ...spot.sourcePos },
        errorM,
        isCrossBranch: isCross,
        coarse: true,
      });
    }
  }

  /** Remove pending/aged tracks from destroyed EWRs or sunk flagship radars so C2 cuts actually blind receivers. */
  pruneDeadNodes(liveUids: ReadonlySet<string>, timeS: number): void {
    for (const [k, slot] of this.channels) {
      slot.pending = slot.pending.filter((p) => liveUids.has(p.sourceUid));
      if (slot.active && !liveUids.has(slot.active.sourceUid) && timeS - slot.active.reportedAtS > 12.0) {
        slot.active = null;
      }
      if (!slot.active && slot.pending.length === 0) this.channels.delete(k);
    }
    for (const [k, slot] of this.sameShip) {
      slot.pending = slot.pending.filter((p) => liveUids.has(p.sourceUid));
      if (slot.active && !liveUids.has(slot.active.sourceUid) && timeS - slot.active.reportedAtS > 8.0) {
        slot.active = null;
      }
      if (!slot.active && slot.pending.length === 0) this.sameShip.delete(k);
    }
  }

  /** Retrieve all delayed/dead-reckoned IADS tracks visible to `branch` at `timeS`. */
  tracksForBranch(
    branch: SovietBranch,
    timeS: number,
    consumerPos?: Vec3,
    maxRangeM?: number,
    consumerUid?: string,
  ): IadsRelayedTrack[] {
    const out = new Map<string, IadsRelayedTrack>();
    for (const [k, slot] of this.channels) {
      if (!k.endsWith(`:${branch}`)) continue;
      const act = this.advanceSlot(slot, timeS);
      if (!act) continue;
      if (consumerPos && !act.isCrossBranch && act.sourceBranch === 'army' && branch === 'army') {
        if (Math.hypot(consumerPos.x - act.sourcePos.x, consumerPos.y - act.sourcePos.y) > 15_000) continue;
      }
      if (consumerPos && maxRangeM !== undefined) {
        const d = Math.hypot(act.pos.x - consumerPos.x, act.pos.y - consumerPos.y);
        if (d > maxRangeM) continue;
      }
      out.set(act.targetId, materializeReport(act, timeS));
    }

    if (consumerUid && branch === 'vmf') {
      for (const [k, slot] of this.sameShip) {
        if (!k.endsWith(`:${consumerUid}`)) continue;
        const act = this.advanceSlot(slot, timeS);
        if (!act) continue;
        const existing = out.get(act.targetId);
        if (!existing || act.reportedAtS >= existing.reportedAtS) {
          out.set(act.targetId, materializeReport(act, timeS));
        }
      }
    }

    return [...out.values()];
  }

  /** True if the given unit has received an IADS-matured track within `maxRangeM` for its branch. */
  isUnitCued(uid: string, branch: SovietBranch, pos: Vec3, timeS: number, maxRangeM = 50_000): boolean {
    return this.tracksForBranch(branch, timeS, pos, maxRangeM, uid).length > 0;
  }

  /** Return branch-tagged cued targets ready at `timeS` for `NavalGunSystem.step()`. */
  cuedTargetsForNavalGuns(timeS: number): Array<{ targetId: string; pos: Vec3; branch: SovietBranch }> {
    const out: Array<{ targetId: string; pos: Vec3; branch: SovietBranch }> = [];
    for (const branch of BRANCHES) {
      for (const tr of this.tracksForBranch(branch, timeS)) {
        out.push({ targetId: tr.targetId, pos: tr.pos, branch });
      }
    }
    return out;
  }

  /** Compute a branch-siloed, relay-delayed Soviet GCI intercept vector for a fighter defending `anchorPos`. */
  vectorForFighter(
    fighterPos: Vec3,
    anchorPos: Vec3,
    opts: {
      branch: SovietBranch;
      aircraftId?: string;
      timeS: number;
      maxAlertRadiusM?: number;
      maxLeashM: number;
      fighterSpeedMs: number;
      preferSternConversion?: boolean;
      sourceShipUid?: string;
    },
  ): NavalGciVector | null {
    const tracks = this.tracksForBranch(opts.branch, opts.timeS, anchorPos, undefined, opts.sourceShipUid);
    if (tracks.length === 0) return null;
    const maxAlert = opts.maxAlertRadiusM ?? 140_000;

    let best: IadsRelayedTrack | null = null;
    let bestScore = Infinity;
    let bestAnchorDist = Infinity;

    for (const tr of tracks) {
      const distAnchor = Math.hypot(tr.pos.x - anchorPos.x, tr.pos.y - anchorPos.y);
      if (distAnchor > maxAlert) continue;

      const toAnchorX = anchorPos.x - tr.pos.x;
      const toAnchorY = anchorPos.y - tr.pos.y;
      const closingMs = distAnchor > 1 ? (tr.vel.x * toAnchorX + tr.vel.y * toAnchorY) / distAnchor : 0;
      const minClosing = maxAlert > 160_000 ? 15 : 40;
      if (distAnchor > 78_000 && closingMs < minClosing) continue;

      const closingBias = closingMs > 60 ? 0.72 : closingMs > 0 ? 0.88 : 1.15;
      const crossBranchBias = tr.isCrossBranch ? 1.25 : 1.0;
      const score = distAnchor * closingBias * crossBranchBias;
      if (score < bestScore) {
        bestScore = score;
        best = tr;
        bestAnchorDist = distAnchor;
      }
    }

    if (!best) return null;

    const distFighter = Math.hypot(best.pos.x - fighterPos.x, best.pos.y - fighterPos.y);
    const tgtHorizSpd = Math.hypot(best.vel.x, best.vel.y);
    let ix: number;
    let iy: number;
    let iz: number;
    let geometry: 'stern-conversion' | 'barrier-lead' = 'barrier-lead';

    if (best.coarse) {
      // Brief AAA sighting -> general corridor search area without pinpoint stern conversion
      const leadT = clamp(distFighter / Math.max(opts.fighterSpeedMs * 1.4, 240), 2.0, 14.0);
      ix = best.pos.x + best.vel.x * leadT * 0.40;
      iy = best.pos.y + best.vel.y * leadT * 0.40;
      iz = clamp(best.pos.z + 1_100, 1_000, 2_200);
    } else if (opts.preferSternConversion && tgtHorizSpd > 60 && tgtHorizSpd < 340 && distFighter > 8_500 && distFighter < 68_000) {
      geometry = 'stern-conversion';
      const tvx = best.vel.x / tgtHorizSpd;
      const tvy = best.vel.y / tgtHorizSpd;
      const relX = fighterPos.x - best.pos.x;
      const relY = fighterPos.y - best.pos.y;
      const rightX = tvy;
      const rightY = -tvx;
      const sideSign = relX * rightX + relY * rightY >= 0 ? 1 : -1;
      const leadT = clamp(distFighter / Math.max(opts.fighterSpeedMs * 1.3, 240), 2.0, 18.0);
      const projX = best.pos.x + best.vel.x * leadT * 0.55;
      const projY = best.pos.y + best.vel.y * leadT * 0.55;
      const behindDist = clamp(distFighter * 0.14, 3_200, 6_000);
      const sideOffset = clamp(distFighter * 0.08, 1_400, 3_200);
      ix = projX - tvx * behindDist + rightX * sideOffset * sideSign;
      iy = projY - tvy * behindDist + rightY * sideOffset * sideSign;
      iz = clamp(best.pos.z + (best.pos.z > 2500 ? -450 : 600), 450, 10_500);
    } else {
      const leadT = clamp(distFighter / Math.max(opts.fighterSpeedMs * 1.45, 220), 1.0, 22.0);
      ix = best.pos.x + best.vel.x * leadT * 0.65;
      iy = best.pos.y + best.vel.y * leadT * 0.65;
      iz = clamp(best.pos.z + 400, 450, 10_500);
    }

    const barrierR = opts.maxLeashM * 0.88;
    const bx = ix - anchorPos.x;
    const by = iy - anchorPos.y;
    const bDist = Math.hypot(bx, by);
    if (bDist > barrierR && bDist > 1) {
      const f = barrierR / bDist;
      ix = anchorPos.x + bx * f;
      iy = anchorPos.y + by * f;
    }

    return {
      targetId: best.targetId,
      targetName: best.targetName,
      isPlayer: best.isPlayer,
      targetPos: { ...best.pos },
      targetVel: { ...best.vel },
      interceptPos: { x: ix, y: iy, z: iz },
      geometry,
      detectedByName: best.sourceName,
      radarName: best.radarName,
      fresh: best.fresh,
      intruderDistFromAnchorM: bestAnchorDist,
      coarse: best.coarse,
      uncertaintyM: best.coarse ? best.errorM : undefined,
      searchAltM: best.coarse ? iz : undefined,
    };
  }
}
