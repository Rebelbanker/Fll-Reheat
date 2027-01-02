import type { Rng } from '../battle/rng';
import type { AircraftSpec } from '../aircraft';
import { registeredAircraftSpec } from '../aircraftRegistry';
import type { CountermeasureFit } from '../countermeasures';
import { QRA_VISUAL_SCRAMBLE_RANGE_M } from '../ai/runwayOps';
import { type Vec3 } from '../vec';
import { runwayFrame, type RunwaySpec } from '../world';
import { targetDataFromAircraft } from './aiTraffic';
import type { Racetrack } from './targetFlight';
import type { TargetData } from './engagementTypes';
import type { GroundTarget, GroundTargetType } from './groundTargets';

// Pure IADS-driven QRA parked-aircraft & scramble director (Stage 2a).
// Spawns physical parked QRA jets on the apron (destructible by stealth/low-level air strikes before launch),
// monitors friendly radar tracks within scramble alert range, counts down a realistic 45-90 s alert delay,
// removes surviving parked jets from ground targets, and spawns them on runway climbout.

const qraGroundTypes = new Map<string, string>();

export function registerQraGroundType(aircraftId: string, groundTypeId: string): void {
  qraGroundTypes.set(aircraftId, groundTypeId);
}

export function unregisterQraGroundType(aircraftId: string): void {
  qraGroundTypes.delete(aircraftId);
}

export function qraGroundTypeFor(aircraftId: string): string | undefined {
  return qraGroundTypes.get(aircraftId) ?? registeredAircraftSpec(aircraftId)?.ai?.qraGroundTypeId;
}

export interface QraBaseConfig {
  airfieldId: string;
  airfieldName: string;
  team: 'blue' | 'red';
  aircraftId: string;
  callsignPrefix: string;
  runway: RunwaySpec;
  apronOffsetM?: { along?: number; across?: number };
  /** The base's own alert stands, used before `apronOffsetM`. `hdg` in compass degrees. */
  stands?: ReadonlyArray<{ x: number; y: number; hdg: number }>;
  count: number;
  operational: boolean;
  weaponIdOverride?: string;
  reverse?: boolean;
  /** Seconds this pair needs more than one whose crews sit ready in their jets. */
  laterS?: number;
}

export interface QraAlertSnapshot {
  airfieldId: string;
  airfieldName: string;
  team: 'blue' | 'red';
  aircraftId: string;
  callsignPrefix: string;
  state: 'ready' | 'scrambling' | 'airborne' | 'neutralized';
  remainingS: number | null;
  count: number;
}

export interface QraScrambleSpawn {
  team: 'blue' | 'red';
  airfieldId: string;
  airfieldName: string;
  aircraftId: string;
  callsign: string;
  data: TargetData;
  track: Racetrack;
  rtbAirfieldId: string;
  weaponIdOverride?: string;
  /** Populated when player is within QRA_VISUAL_SCRAMBLE_RANGE_M so QRA fighters execute a 6-DOF runway takeoff roll. */
  runwayLaunch?: {
    runway: RunwaySpec;
    airfieldId: string;
    /** Left out: into the wind. */
    reverse?: boolean;
    releaseDelayS: number;
    alongM: number;
    offsetM: number;
  };
}

export interface QraStepContext {
  ground: GroundTarget[];
  natoTrackPositions: ReadonlyArray<Vec3>;
  sovietTrackPositions: ReadonlyArray<Vec3>;
  groundAt: (x: number, y: number) => number;
  rng: Rng;
  aircraftLookup: (id: string) => AircraftSpec | undefined;
  countermeasureLookup?: (spec: AircraftSpec) => CountermeasureFit | undefined;
  viewerPos?: Vec3 | null;
  onSpawn: (spawn: QraScrambleSpawn) => void;
}

interface InternalQraPair {
  pairId: string;
  cfg: QraBaseConfig;
  centre: { x: number; y: number };
  parkedUids: string[];
  state: 'ready' | 'scrambling' | 'airborne' | 'neutralized';
  remainingS: number | null;
}

export interface QraScrambleNotice {
  team: 'blue' | 'red';
  airfieldId: string;
  airfieldName: string;
  aircraftId: string;
  callsign: string;
  count: number;
}

const ALERT_RADIUS_M = 165_000;

export class QraDirector {
  private readonly pairs: InternalQraPair[] = [];
  private evalAccumS = 0;

  /**
   * Populate physical parked QRA aircraft ground targets on each operational fighter base's apron.
   * Returns the created GroundTarget list (which the caller adds into `strike.ground`).
   */
  spawnParkedQra(
    configs: ReadonlyArray<QraBaseConfig>,
    groundTypes: ReadonlyArray<GroundTargetType>,
    groundAt: (x: number, y: number) => number,
    more = false,
  ): GroundTarget[] {
    if (!more) this.pairs.length = 0;
    const first = this.pairs.length;
    const typeById = new Map(groundTypes.map((t) => [t.id, t]));
    const spawned: GroundTarget[] = [];
    for (let i = 0; i < configs.length; i++) {
      const cfg = configs[i]!;
      const typeId = qraGroundTypeFor(cfg.aircraftId);
      const gt = typeId ? typeById.get(typeId) : undefined;
      if (!cfg.operational || cfg.count <= 0 || !gt) continue;

      const rw = runwayFrame(cfg.runway);
      const dirSign = cfg.reverse ? -1 : 1;
      const baseAlong = cfg.apronOffsetM?.along ?? rw.length * (cfg.reverse ? 0.72 : 0.28) + (cfg.laterS ? 100 * dirSign : 0);
      const baseAcross = cfg.apronOffsetM?.across ?? 115;
      const lx = -rw.uy * dirSign;
      const ly = rw.ux * dirSign;
      const centreX = rw.x0 + rw.ux * (rw.length * 0.5);
      const centreY = rw.y0 + rw.uy * (rw.length * 0.5);
      const pairId = `qra-${cfg.airfieldId.toLowerCase()}-${first + i}`;
      const parkedUids: string[] = [];
      // Face parked nose back toward the runway taxiway
      const headingRad = Math.atan2(-lx, -ly);

      for (let k = 0; k < cfg.count; k++) {
        const along = baseAlong + k * 34 * dirSign;
        const stand = cfg.stands?.[k];
        const x = stand?.x ?? rw.x0 + rw.ux * along + lx * baseAcross;
        const y = stand?.y ?? rw.y0 + rw.uy * along + ly * baseAcross;
        const z = stand ? groundAt(x, y) : Math.max(groundAt(x, y), Math.min(rw.z0, rw.z1));
        const uid = `${pairId}-${k + 1}`;
        parkedUids.push(uid);
        spawned.push({
          uid,
          // Red may fly Western jets (campaigns with guests).
          type: cfg.team === 'red' && gt.faction !== 'soviet' ? { ...gt, faction: 'soviet' } : gt,
          pos: { x, y, z },
          headingRad: stand ? (stand.hdg * Math.PI) / 180 : headingRad,
          damage: 0,
          destroyed: false,
          qraAircraftId: cfg.aircraftId,
          qraAirfieldId: cfg.airfieldId,
          qraPairId: pairId,
        });
      }

      this.pairs.push({
        pairId,
        cfg,
        centre: { x: centreX, y: centreY },
        parkedUids,
        state: 'ready',
        remainingS: null,
      });
    }
    return spawned;
  }

  /** Step IADS scramble triggers and alert countdowns. Returns any pairs that launched this step. */
  step(dt: number, _timeS: number, ctx: QraStepContext): QraScrambleNotice[] {
    const notices: QraScrambleNotice[] = [];
    this.evalAccumS += dt;
    if (this.evalAccumS < 0.5) return notices;
    const stepS = this.evalAccumS;
    this.evalAccumS = 0;

    for (const pair of this.pairs) {
      if (pair.state === 'airborne' || pair.state === 'neutralized') continue;

      const runwayDestroyed = ctx.ground.some(
        (g) => g.destroyed && g.type.kind === 'runway' && Math.hypot(g.pos.x - pair.centre.x, g.pos.y - pair.centre.y) <= 2_500,
      );
      const aliveParked = ctx.ground.filter((g) => g.qraPairId === pair.pairId && !g.destroyed);
      if (runwayDestroyed || aliveParked.length === 0) {
        pair.state = 'neutralized';
        pair.remainingS = null;
        continue;
      }

      if (pair.state === 'ready') {
        const tracks = pair.cfg.team === 'blue' ? ctx.natoTrackPositions : ctx.sovietTrackPositions;
        const raidNear = tracks.some((p) => Math.hypot(p.x - pair.centre.x, p.y - pair.centre.y) <= ALERT_RADIUS_M);
        if (raidNear) {
          pair.state = 'scrambling';
          pair.remainingS = 45 + ctx.rng.next() * 45 + (pair.cfg.laterS ?? 0);
        }
        continue;
      }

      // 'scrambling' countdown
      pair.remainingS = Math.max(0, (pair.remainingS ?? 45) - stepS);
      if (pair.remainingS > 0) continue;

      const spec = ctx.aircraftLookup(pair.cfg.aircraftId);
      if (!spec) {
        pair.state = 'neutralized';
        continue;
      }

      // Vacate surviving parked aircraft meshes from strike.ground and spawn airborne climbout fighters
      const vacateIds = new Set(aliveParked.map((g) => g.uid));
      for (let i = ctx.ground.length - 1; i >= 0; i--) {
        if (vacateIds.has(ctx.ground[i]!.uid)) ctx.ground.splice(i, 1);
      }

      const rw = runwayFrame(pair.cfg.runway);
      const climbHeading = pair.cfg.reverse ? rw.heading + Math.PI : rw.heading;
      const endAlong = pair.cfg.reverse ? -650 : rw.length + 650;
      const fx = Math.sin(climbHeading);
      const fy = Math.cos(climbHeading);
      const cm = ctx.countermeasureLookup?.(spec);
      const baseData = targetDataFromAircraft(spec, 390, `${pair.cfg.callsignPrefix} 1`, cm);
      const inVisualRange = Boolean(
        ctx.viewerPos && Math.hypot(ctx.viewerPos.x - pair.centre.x, ctx.viewerPos.y - pair.centre.y) <= QRA_VISUAL_SCRAMBLE_RANGE_M,
      );

      for (let k = 0; k < aliveParked.length; k++) {
        const px = rw.x0 + rw.ux * endAlong - k * (fx * 900 + fy * 450);
        const py = rw.y0 + rw.uy * endAlong - k * (fy * 900 - fx * 450);
        const z = Math.max(ctx.groundAt(px, py), Math.max(rw.z0, rw.z1)) + 320 + k * 90;
        const callsign = `${pair.cfg.callsignPrefix} ${k + 1}`;
        ctx.onSpawn({
          team: pair.cfg.team,
          airfieldId: pair.cfg.airfieldId,
          airfieldName: pair.cfg.airfieldName,
          aircraftId: pair.cfg.aircraftId,
          callsign,
          data: { ...baseData, name: callsign },
          track: {
            px,
            py,
            headingRad: climbHeading,
            legM: 45_000,
            turnRadiusM: 4_000,
            z,
            right: true,
          },
          rtbAirfieldId: pair.cfg.airfieldId,
          weaponIdOverride: pair.cfg.weaponIdOverride,
          ...(inVisualRange
            ? {
                runwayLaunch: {
                  runway: pair.cfg.runway,
                  airfieldId: pair.cfg.airfieldId,
                  reverse: pair.cfg.reverse,
                  releaseDelayS: k * 6,
                  alongM: k === 0 ? 90 : 45,
                  offsetM: k === 0 ? -9 : 9,
                },
              }
            : {}),
        });
      }

      pair.state = 'airborne';
      pair.remainingS = 0;
      notices.push({
        team: pair.cfg.team,
        airfieldId: pair.cfg.airfieldId,
        airfieldName: pair.cfg.airfieldName,
        aircraftId: pair.cfg.aircraftId,
        callsign: `${pair.cfg.callsignPrefix} 1`,
        count: aliveParked.length,
      });
    }

    return notices;
  }

  getAlerts(): QraAlertSnapshot[] {
    return this.pairs.map((p) => ({
      airfieldId: p.cfg.airfieldId,
      airfieldName: p.cfg.airfieldName,
      team: p.cfg.team,
      aircraftId: p.cfg.aircraftId,
      callsignPrefix: p.cfg.callsignPrefix,
      state: p.state,
      remainingS: p.remainingS === null ? null : Math.ceil(p.remainingS),
      count: p.cfg.count,
    }));
  }
}
