import { K_RADAR, horizonDistanceM, lineOfSight } from '../sensors/lineOfSight';
import type { SensedObject, SensorEnvironment } from '../sensors/observe';
import { transmission } from '../sensors/transmission';
import { rcsAt } from '../signatures';
import { DEG, clamp, dot, length, normalize, qRotateInv, scale, sub, type Vec3 } from '../vec';
import type { GroundTarget } from './groundTargets';
import type { AaaSpotReport } from './navalGuns';
import {
  evaluateShipRadar,
  type NavalGciVector,
  type NavalRadarSpec,
  type NavalTrackedAircraft,
  type ShipRadarObservation,
} from './navalRadar';

// Authentic 1986 NATO Iceland Air Defense System (NADGE + Site H-1/H-3 Radomes + E-3A MAGIC 01 AWACS + I-HAWK/VADS):
// Pure deterministic simulation module applying symmetric radar horizon, terrain LOS, sea/ground clutter,
// multipath, Doppler notch, mechanical sweep dwell, milder high-cover distraction, and NADGE relay latency.
// Zero Three.js or DOM imports.

export const NATO_RADAR_SPECS: Readonly<Record<string, NavalRadarSpec>> = {
  'nato-radome': {
    shipTypeId: 'nato-radome',
    radarName: 'AN/FPS-93A (Iceland IADS)',
    band: 'radar-s',
    maxElevDeg: 40,
    maxAltM: 32_000,
    mastHeightM: 24,
    maxRangeM: 389_000,
    refRangeM: 160_000,
    scanPeriodS: 10.0,
    clutterElevDeg: 1.8,
    seaClutterLossDb: 8,
    groundClutterLossDb: 15,
    multipathAltM: 70,
    minAltM: 15,
    notchMs: 20,
    canVectorFighters: true,
  },
  'ihawk-radar': {
    shipTypeId: 'ihawk-radar',
    radarName: 'AN/MPQ-46/50 I-HAWK PAR',
    band: 'radar-x',
    maxElevDeg: 65,
    maxAltM: 22_000,
    mastHeightM: 8,
    maxRangeM: 100_000,
    refRangeM: 65_000,
    // 2026-12-18 range review: refRangeM raised from 52 km to the published look-up figure; clutter losses raised 3.9 dB so low-level detection stays as before.
    scanPeriodS: 6.0,
    clutterElevDeg: 2.0,
    seaClutterLossDb: 10.9,
    groundClutterLossDb: 16.9,
    multipathAltM: 55,
    minAltM: 18,
    notchMs: 18,
    canVectorFighters: true,
  },
};

export interface NatoAwacsUnit {
  id: string;
  name: string;
  obj: SensedObject;
  alive: boolean;
}

export interface NatoRelayedTrack {
  targetId: string;
  targetName: string;
  pos: Vec3;
  vel: Vec3;
  reportedAtS: number;
  readyAtS: number;
  sourceUid: string;
  sourceName: string;
  radarName: string;
  sourcePos: Vec3;
  errorM: number;
  fresh: boolean;
  coarse?: boolean;
}

interface QueuedNatoReport {
  targetId: string;
  targetName: string;
  pos: Vec3;
  vel: Vec3;
  reportedAtS: number;
  readyAtS: number;
  sourceUid: string;
  sourceName: string;
  radarName: string;
  sourcePos: Vec3;
  errorM: number;
  coarse?: boolean;
}

interface NatoChannelSlot {
  active: QueuedNatoReport | null;
  pending: QueuedNatoReport[];
}

const TWO_PI = Math.PI * 2;
const SCAN_STEP_S = 0.5;
const AWACS_SWEEP_PERIOD_S = 10.0;
const AWACS_LOOKDOWN_RANGE_M = 398_000;
const AWACS_LOOKUP_RANGE_M = 556_000;
const AWACS_NOTCH_MS = 24;

function azDiff(a: number, b: number): number {
  let d = (a - b) % TWO_PI;
  if (d > Math.PI) d -= TWO_PI;
  if (d < -Math.PI) d += TWO_PI;
  return d;
}

function hashAzRad(uid: string): number {
  let h = 2166136261;
  for (let i = 0; i < uid.length; i++) {
    h ^= uid.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) / 4294967296) * TWO_PI;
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

function isAzSwept(prevAz: number, sweptDelta: number, bearingAz: number, halfBeamRad: number): boolean {
  const rel = (((bearingAz - prevAz) % TWO_PI) + TWO_PI) % TWO_PI;
  return rel <= sweptDelta + halfBeamRad || TWO_PI - rel <= halfBeamRad;
}

function materializeNatoReport(r: QueuedNatoReport, timeS: number): NatoRelayedTrack {
  const ageS = Math.max(0, timeS - r.reportedAtS);
  const [jx, jy] = hashSignedPair(`${r.sourceUid}:${r.targetId}:${Math.floor(r.reportedAtS)}`);
  return {
    targetId: r.targetId,
    targetName: r.targetName,
    pos: {
      x: r.pos.x + r.vel.x * ageS + jx * r.errorM,
      y: r.pos.y + r.vel.y * ageS + jy * r.errorM,
      z: Math.max(40, r.pos.z + r.vel.z * ageS),
    },
    vel: { ...r.vel },
    reportedAtS: r.reportedAtS,
    readyAtS: r.readyAtS,
    sourceUid: r.sourceUid,
    sourceName: r.sourceName,
    radarName: r.radarName,
    sourcePos: { ...r.sourcePos },
    errorM: r.errorM,
    fresh: r.coarse ? ageS <= 28 : ageS <= 14,
    coarse: r.coarse,
  };
}

export class NatoIads {
  private readonly channels = new Map<string, NatoChannelSlot>();
  private readonly sweepState = new Map<string, { azRad: number; lastStepS: number }>();
  private readonly contactSweeps = new Map<string, { hits: number; firstS: number; lastS: number }>();
  private scanAccumS = 0;

  constructor(private readonly radarSpecs: Readonly<Record<string, NavalRadarSpec>> = NATO_RADAR_SPECS) {}

  reset(): void {
    this.channels.clear();
    this.sweepState.clear();
    this.contactSweeps.clear();
    this.scanAccumS = 0;
  }

  private pushReport(rep: QueuedNatoReport): void {
    let slot = this.channels.get(rep.targetId);
    if (!slot) {
      slot = { active: null, pending: [] };
      this.channels.set(rep.targetId, slot);
    }
    this.advanceSlot(slot, rep.reportedAtS);
    const lastPending = slot.pending[slot.pending.length - 1];
    if (lastPending && lastPending.sourceUid === rep.sourceUid && rep.reportedAtS - lastPending.reportedAtS < 0.45) {
      return;
    }
    slot.pending.push(rep);
    if (slot.pending.length > 96) slot.pending.shift();
  }

  private advanceSlot(slot: NatoChannelSlot, timeS: number): QueuedNatoReport | null {
    while (slot.pending.length > 0 && slot.pending[0]!.readyAtS <= timeS) {
      const next = slot.pending.shift()!;
      const activeRecentPrecision = Boolean(
        slot.active && !slot.active.coarse && next.coarse && next.reportedAtS - slot.active.reportedAtS <= 10.0,
      );
      if (!activeRecentPrecision && (!slot.active || next.reportedAtS >= slot.active.reportedAtS)) {
        slot.active = next;
      }
    }
    if (slot.active) {
      const maxAgeS = slot.active.coarse ? 28.0 : 24.0;
      if (timeS - slot.active.reportedAtS > maxAgeS) {
        slot.active = null;
      }
    }
    return slot.active;
  }

  /** Step NATO ground surveillance radars & airborne E-3A AWACS against live hostile aircraft at 2 Hz. */
  step(
    dt: number,
    timeS: number,
    ground: ReadonlyArray<GroundTarget>,
    redAir: ReadonlyArray<NavalTrackedAircraft>,
    env: SensorEnvironment,
    groundAt: (x: number, y: number) => number,
    awacsUnits: ReadonlyArray<NatoAwacsUnit> = [],
    forceImmediate = false,
    jammers: ReadonlyArray<{ id: string; pos: Vec3; powerDb: number }> = [],
  ): void {
    this.scanAccumS += dt;
    if (!forceImmediate && this.scanAccumS < SCAN_STEP_S) return;
    const sweepDt = forceImmediate ? Math.max(dt, SCAN_STEP_S) : this.scanAccumS;
    this.scanAccumS = 0;

    const liveRed = redAir.filter((a) => a.alive);
    if (liveRed.length === 0) return;

    const redAgl = new Map<string, number>();
    for (const ac of liveRed) {
      const gnd = Math.max(0, env.los ? env.los.heightAt(ac.obj.pos.x, ac.obj.pos.y) : groundAt(ac.obj.pos.x, ac.obj.pos.y));
      redAgl.set(ac.id, Math.max(0, ac.obj.pos.z - gnd));
    }

    // 1. Fixed Blue Ground Radars (theater-configured radar specs; defaults to 1986 AN/FPS-93A + I-HAWK)
    for (const g of ground) {
      if (g.destroyed || g.burning || g.withdrawing || g.type.faction !== 'nato') continue;
      const spec = this.radarSpecs[g.type.id];
      if (!spec) continue;

      let sw = this.sweepState.get(g.uid);
      if (!sw) {
        sw = { azRad: hashAzRad(g.uid), lastStepS: timeS };
        this.sweepState.set(g.uid, sw);
      }
      const prevAz = sw.azRad;
      const sweptDelta = (TWO_PI / Math.max(spec.scanPeriodS, 1.0)) * sweepDt;
      sw.azRad = (prevAz + sweptDelta) % TWO_PI;
      sw.lastStepS = timeS;

      const perRadar: Array<{ ac: NavalTrackedAircraft; obs: ShipRadarObservation; targetAgl: number; bearingRad: number }> = [];
      for (const ac of liveRed) {
        const obs = evaluateShipRadar(g, ac.obj, env, groundAt, spec);
        if (!obs) continue;
        const bearingRad = Math.atan2(ac.obj.pos.x - g.pos.x, ac.obj.pos.y - g.pos.y);
        perRadar.push({ ac, obs, targetAgl: redAgl.get(ac.id) ?? 0, bearingRad });
      }

      // Soviet Tu-16K standoff barrage EW jamming along the same ~18° azimuth strobe within 160 km
      if (jammers.length > 0) {
        const jamCos = Math.cos(18 * DEG);
        const radarOrigin: Vec3 = { x: g.pos.x, y: g.pos.y, z: g.pos.z + spec.mastHeightM };
        for (const e of perRadar) {
          if (!e.obs.detected) continue;
          const acDir = normalize(sub(e.ac.obj.pos, radarOrigin));
          for (const jm of jammers) {
            const jmVec = sub(jm.pos, radarOrigin);
            if (length(jmVec) > 160_000) continue;
            if (env.los && !lineOfSight(env.los, radarOrigin, jm.pos, { k: K_RADAR }).clear) continue;
            if (dot(acDir, normalize(jmVec)) < jamCos) continue;
            e.obs.snr *= 10 ** (-jm.powerDb / 10);
            if (e.obs.snr < 1.0) {
              e.obs.detected = false;
              e.obs.blockedBy = e.obs.clutterLossDb >= 6 ? 'clutter' : 'snr';
              break;
            }
          }
        }
      }

      // Milder NATO operator distraction under high-cover threats (+5 dB same sector / +10 dB >= 35 deg off-axis)
      const distractions = perRadar.filter(
        (e) => e.obs.detected && e.obs.clutterKind === 'none' && (e.targetAgl >= 1_200 || e.obs.snr >= 10.0),
      );
      if (distractions.length >= 1) {
        distractions.sort((a, b) => b.obs.snr - a.obs.snr);
        const primary = distractions[0]!;
        for (const e of perRadar) {
          if (!e.obs.detected || e.targetAgl >= 450) continue;
          if (distractions.some((d) => d.ac.id === e.ac.id)) continue;
          const distRef = primary.ac.id !== e.ac.id ? primary : distractions[1];
          if (!distRef) continue;
          const azDiffDeg = Math.abs(azDiff(e.bearingRad, distRef.bearingRad)) / DEG;
          const fixDb = azDiffDeg >= 35 ? 10.0 : 5.0;
          e.obs.snr *= 10 ** (-fixDb / 10);
          if (e.obs.snr < 1.0) {
            e.obs.detected = false;
            e.obs.blockedBy = 'distracted';
          }
        }
      }

      for (const e of perRadar) {
        if (!e.obs.detected) continue;
        const csKey = `${g.uid}:${e.ac.id}`;
        let confirmed = forceImmediate;
        if (!forceImmediate) {
          const halfBeamRad = (e.obs.clutterKind === 'none' ? 12 : 6) * DEG;
          const swept = isAzSwept(prevAz, sweptDelta, e.bearingRad, halfBeamRad);
          let cs = this.contactSweeps.get(csKey);
          if (swept) {
            if (!cs || timeS - cs.lastS > spec.scanPeriodS * 2.4) {
              cs = { hits: 1, firstS: timeS, lastS: timeS };
            } else if (timeS - cs.lastS >= spec.scanPeriodS * 0.55) {
              cs = { hits: cs.hits + 1, firstS: cs.firstS, lastS: timeS };
            }
            this.contactSweeps.set(csKey, cs);
          }
          const illuminated = Boolean(cs && timeS - cs.lastS <= spec.scanPeriodS * 1.15);
          const clearHigh = e.obs.clutterKind === 'none' && e.targetAgl >= 600 && e.obs.snr >= 1.5;
          const clearStrong = e.obs.clutterKind === 'none' && e.obs.snr >= 12.0;
          confirmed = Boolean(illuminated && cs && (cs.hits >= 2 || (clearHigh && cs.hits >= 1) || (clearStrong && cs.hits >= 1)));
        }
        if (!confirmed) continue;

        const isDigital = awacsUnits.some((aw) => aw.alive);
        this.pushReport({
          targetId: e.ac.id,
          targetName: e.ac.name,
          pos: { ...e.ac.obj.pos },
          vel: { ...e.ac.obj.vel },
          reportedAtS: timeS,
          readyAtS: timeS + (isDigital ? 3.5 : 5.5),
          sourceUid: g.uid,
          sourceName: g.type.name,
          radarName: spec.radarName,
          sourcePos: { ...g.pos },
          errorM: isDigital ? 160 : 260,
        });
      }
    }

    // 2. Airborne E-3A Sentry AWACS (AN/APY-1 look-down pulse-Doppler surveillance)
    for (const aw of awacsUnits) {
      if (!aw.alive) continue;
      let sw = this.sweepState.get(aw.id);
      if (!sw) {
        sw = { azRad: hashAzRad(aw.id), lastStepS: timeS };
        this.sweepState.set(aw.id, sw);
      }
      const prevAz = sw.azRad;
      const sweptDelta = (TWO_PI / AWACS_SWEEP_PERIOD_S) * sweepDt;
      sw.azRad = (prevAz + sweptDelta) % TWO_PI;
      sw.lastStepS = timeS;

      for (const ac of liveRed) {
        const d = sub(ac.obj.pos, aw.obj.pos);
        const horiz = Math.hypot(d.x, d.y);
        const R = length(d);
        if (R < 500) continue;
        const targetGround = Math.max(0, env.los ? env.los.heightAt(ac.obj.pos.x, ac.obj.pos.y) : groundAt(ac.obj.pos.x, ac.obj.pos.y));
        const targetAgl = redAgl.get(ac.id) ?? Math.max(0, ac.obj.pos.z - targetGround);
        if (targetAgl < 15) continue;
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
        const ecmScale = 10 ** (-(ac.obj.ecmDb ?? 0) / 40);
        let maxR = baseR * rcsScale * ecmScale;
        const trans = transmission(env.air, aw.obj.pos, ac.obj.pos, 'radar-s');
        maxR *= Math.sqrt(Math.max(trans.t, 1e-6));
        if (targetAgl < 180) {
          const overLand = targetGround > 2;
          const mp = clamp(1 - targetAgl / 180, 0, 1);
          maxR *= 1 - (overLand ? 0.35 : 0.22) * mp * mp;
        }
        if (jammers.length > 0) {
          const jamCos = Math.cos(18 * DEG);
          for (const jm of jammers) {
            const jmVec = sub(jm.pos, aw.obj.pos);
            const jmDist = length(jmVec);
            if (jmDist < 500 || jmDist > 160_000) continue;
            if (env.los && !lineOfSight(env.los, aw.obj.pos, jm.pos, { k: K_RADAR }).clear) continue;
            if (dot(dir, scale(jmVec, 1 / jmDist)) >= jamCos) {
              maxR *= 10 ** (-jm.powerDb / 40);
            }
          }
        }
        if (R > maxR) continue;
        if (horiz > horizonDistanceM(Math.max(50, aw.obj.pos.z), Math.max(20, ac.obj.pos.z), K_RADAR)) continue;
        if (env.los && !lineOfSight(env.los, aw.obj.pos, ac.obj.pos, { k: K_RADAR }).clear) continue;

        // AN/APY-1 Doppler notch inside low-altitude ground clutter
        const tgtSpd = length(ac.obj.vel);
        if (targetAgl < 3_500 && tgtSpd > 40) {
          const radialMs = Math.abs(dot(ac.obj.vel, dir));
          if (radialMs < AWACS_NOTCH_MS) continue;
        }

        const bearingRad = Math.atan2(d.x, d.y);
        const csKey = `${aw.id}:${ac.id}`;
        let confirmed = forceImmediate;
        if (!forceImmediate) {
          const swept = isAzSwept(prevAz, sweptDelta, bearingRad, 14 * DEG);
          let cs = this.contactSweeps.get(csKey);
          if (swept) {
            if (!cs || timeS - cs.lastS > AWACS_SWEEP_PERIOD_S * 2.2) {
              cs = { hits: 1, firstS: timeS, lastS: timeS };
            } else if (timeS - cs.lastS >= AWACS_SWEEP_PERIOD_S * 0.55) {
              cs = { hits: cs.hits + 1, firstS: cs.firstS, lastS: timeS };
            }
            this.contactSweeps.set(csKey, cs);
          }
          const illuminated = Boolean(cs && timeS - cs.lastS <= AWACS_SWEEP_PERIOD_S * 1.15);
          confirmed = Boolean(illuminated && cs && (cs.hits >= 2 || (targetAgl >= 1_200 && cs.hits >= 1)));
        }
        if (!confirmed) continue;

        this.pushReport({
          targetId: ac.id,
          targetName: ac.name,
          pos: { ...ac.obj.pos },
          vel: { ...ac.obj.vel },
          reportedAtS: timeS,
          readyAtS: timeS + 3.0,
          sourceUid: aw.id,
          sourceName: aw.name,
          radarName: 'AN/APY-1 AWACS',
          sourcePos: { ...aw.obj.pos },
          errorM: 120,
        });
      }
    }
  }

  /** Ingest a NATO M163 VADS or Rapier optical spot report as a delayed coarse area vector. */
  ingestAaaSpotReport(spot: AaaSpotReport, timeS: number): void {
    if (spot.faction !== 'nato') return;
    this.pushReport({
      targetId: spot.targetId,
      targetName: spot.targetId,
      pos: { ...spot.targetPos },
      vel: { ...spot.targetVel },
      reportedAtS: timeS,
      readyAtS: timeS + 8.0,
      sourceUid: spot.sourceUid,
      sourceName: spot.sourceName,
      radarName: spot.radarGuided ? `${spot.sourceName} Optical/Range` : `${spot.sourceName} Optical Spot`,
      sourcePos: { ...spot.sourcePos },
      errorM: 1_600,
      coarse: true,
    });
  }

  /** Remove pending/aged tracks from destroyed NATO radomes, HAWK radars, or shot-down E-3A AWACS. */
  pruneDeadNodes(liveUids: ReadonlySet<string>, timeS: number): void {
    for (const [k, slot] of this.channels) {
      slot.pending = slot.pending.filter((p) => liveUids.has(p.sourceUid));
      if (slot.active && !liveUids.has(slot.active.sourceUid) && timeS - slot.active.reportedAtS > 10.0) {
        slot.active = null;
      }
      if (!slot.active && slot.pending.length === 0) this.channels.delete(k);
    }
  }

  tracks(timeS: number, consumerPos?: Vec3, maxRangeM?: number): NatoRelayedTrack[] {
    const out: NatoRelayedTrack[] = [];
    for (const slot of this.channels.values()) {
      const act = this.advanceSlot(slot, timeS);
      if (!act) continue;
      if (consumerPos && maxRangeM !== undefined) {
        if (Math.hypot(act.pos.x - consumerPos.x, act.pos.y - consumerPos.y) > maxRangeM) continue;
      }
      out.push(materializeNatoReport(act, timeS));
    }
    return out;
  }

  isUnitCued(uid: string, pos: Vec3, timeS: number, maxRangeM = 55_000): boolean {
    void uid;
    return this.tracks(timeS, pos, maxRangeM).length > 0;
  }

  cuedTargetsForGuns(timeS: number): Array<{ targetId: string; pos: Vec3 }> {
    return this.tracks(timeS).map((tr) => ({ targetId: tr.targetId, pos: tr.pos }));
  }

  /** Compute a NATO NADGE / AWACS vector for Blue interceptors defending `anchorPos`. */
  vectorForFighter(
    fighterPos: Vec3,
    anchorPos: Vec3,
    opts: {
      timeS: number;
      maxAlertRadiusM?: number;
      maxLeashM: number;
      fighterSpeedMs: number;
    },
  ): NavalGciVector | null {
    const trs = this.tracks(opts.timeS);
    if (trs.length === 0) return null;
    const maxAlert = opts.maxAlertRadiusM ?? 185_000;

    let best: NatoRelayedTrack | null = null;
    let bestScore = Infinity;
    let bestAnchorDist = Infinity;

    for (const tr of trs) {
      const distAnchor = Math.hypot(tr.pos.x - anchorPos.x, tr.pos.y - anchorPos.y);
      if (distAnchor > maxAlert) continue;
      const distFighter = Math.hypot(tr.pos.x - fighterPos.x, tr.pos.y - fighterPos.y);
      const sc = distAnchor * 0.6 + distFighter * 0.4 + (tr.coarse ? 12_000 : 0);
      if (sc < bestScore) {
        bestScore = sc;
        best = tr;
        bestAnchorDist = distAnchor;
      }
    }
    if (!best) return null;

    const distFighter = Math.hypot(best.pos.x - fighterPos.x, best.pos.y - fighterPos.y);
    const leadT = clamp(distFighter / Math.max(opts.fighterSpeedMs * 1.4, 240), 1.5, 18.0);
    let ix = best.pos.x + best.vel.x * (best.coarse ? leadT * 0.4 : leadT * 0.65);
    let iy = best.pos.y + best.vel.y * (best.coarse ? leadT * 0.4 : leadT * 0.65);
    const iz = best.coarse
      ? clamp(best.pos.z + 1_100, 1_000, 2_200)
      : clamp(best.pos.z + 600, 450, 11_000);

    const barrierR = opts.maxLeashM * 0.92;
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
      isPlayer: false,
      targetPos: { ...best.pos },
      targetVel: { ...best.vel },
      interceptPos: { x: ix, y: iy, z: iz },
      geometry: 'barrier-lead',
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
