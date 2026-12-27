import { DEG, clamp, dot, length, normalize, qRotateInv, scale, sub, type Quat, type Vec3 } from '../vec';
import { K_RADAR, horizonDistanceM, lineOfSight } from '../sensors/lineOfSight';
import type { SensorEnvironment } from '../sensors/observe';
import { jammerAboardDb } from '../sensors/jamming';
import type { AircraftSpec } from '../aircraft';
import type { CarriedStore } from '../weapons';
import type { GroundTarget } from '../combat/groundTargets';
import { SOVIET_VESSEL_SPECS } from '../combat/navalSpecs';
import { NAVAL_RADAR_SPECS } from '../combat/navalRadar';

// Sky Guardian 200 Radar Warning Receiver (RWR) and the switch of the radar jammer, built in or in a pod (pure sim, deterministic).
// Detects active hostile ground SAM/EWR radars and radar-equipped hostile aircraft within radar line-of-sight.

export type RwrThreatLevel = 'search' | 'lock' | 'launch';

export interface RwrThreat {
  id: string;
  symbol: string;
  name: string;
  pos: Vec3;
  rangeM: number;
  /** Relative bearing from nose in degrees (-180..+180, + right). */
  relBearingDeg: number;
  level: RwrThreatLevel;
  /** Whether this emitter is an active ground/ship radar valid for BAe ALARM homing. */
  isEmitter: boolean;
}

function emitterMeta(t: GroundTarget): { symbol: string; rangeM: number; lockRangeM: number } | null {
  // Only Soviet radars are known to the receiver: not NATO's, and not the dummies on our own weapons range, which transmit nothing.
  if (t.destroyed || t.burning || t.withdrawing || t.type.faction !== 'soviet') return null;
  const id = t.type.id;
  const ship = SOVIET_VESSEL_SPECS[id];
  if (ship) {
    if (!ship.rwrSymbol || ship.searchRadarRangeM <= 0) return null;
    return { symbol: ship.rwrSymbol, rangeM: ship.searchRadarRangeM, lockRangeM: ship.lockRadarRangeM };
  }
  if (id === 'sa-13-telar') return null; // Passive IR SHORAD: zero RF emission!
  if (id === 'sa-10-radar' || id === 'sa-10-tel') return { symbol: '10', rangeM: 140_000, lockRangeM: 75_000 };
  if (id === 'sa-11-radar') return { symbol: '11', rangeM: 85_000, lockRangeM: 0 }; // Snow Drift only searches; each launcher has its own radar to lock on with
  if (id === 'sa-11-telar') return { symbol: '11', rangeM: 85_000, lockRangeM: 32_000 };
  if (id === 'sa-6-radar' || id === 'sa-6-tel') return { symbol: '6', rangeM: 70_000, lockRangeM: 24_000 };
  if (id === 'sa-8-telar') return { symbol: '8', rangeM: 35_000, lockRangeM: 12_000 };
  if (id === 'zsu-23-4') return { symbol: 'A', rangeM: 18_000, lockRangeM: 4_000 };
  if (id === 'ewr-bar-lock' || id === 'ewr-spoon-rest') return { symbol: 'EW', rangeM: 240_000, lockRangeM: 0 };
  if (t.type.kind === 'radar') return { symbol: 'SR', rangeM: 90_000, lockRangeM: 22_000 };
  if (t.type.kind === 'sam') return { symbol: 'S', rangeM: 55_000, lockRangeM: 20_000 };
  return null;
}

export class RwrSystem {
  threats: RwrThreat[] = [];
  ecmOn = false;
  private accumS = 0;

  /** `spec`: the aircraft it is fitted to, whose built-in jammer it switches. */
  constructor(private readonly spec?: AircraftSpec) {}

  /** Jamming power aboard, dB: the built-in jammer and any pod (0 if there is neither). */
  jammerDb(stores: ReadonlyArray<CarriedStore>): number {
    return jammerAboardDb(this.spec, stores);
  }

  /** Jamming power being sent out now, dB (0 when off or when there is no jammer). */
  activeEcmDb(stores: ReadonlyArray<CarriedStore>): number {
    return this.ecmOn ? this.jammerDb(stores) : 0;
  }

  toggleEcm(stores: ReadonlyArray<CarriedStore>, ecmName = 'Jammer'): { ok: boolean; on: boolean; message: string } {
    if (this.jammerDb(stores) <= 0) {
      this.ecmOn = false;
      return { ok: false, on: false, message: 'No jammer fitted' };
    }
    this.ecmOn = !this.ecmOn;
    return {
      ok: true,
      on: this.ecmOn,
      message: `${ecmName}: ${this.ecmOn ? 'ON' : 'STANDBY'}`,
    };
  }

  /** Switch the jammer on if there is one and it is off (used by WSO/RIO Auto-Defense). Returns true if newly switched ON. */
  ensureEcmOn(stores: ReadonlyArray<CarriedStore>): boolean {
    if (this.ecmOn || this.jammerDb(stores) <= 0) return false;
    this.ecmOn = true;
    return true;
  }

  /** Highest-priority active radar emitter (for ALARM anti-radiation lock or WSO callout). */
  primaryEmitter(): RwrThreat | null {
    const rank = (l: RwrThreatLevel) => (l === 'launch' ? 3 : l === 'lock' ? 2 : 1);
    let best: RwrThreat | null = null;
    for (const t of this.threats) {
      if (!t.isEmitter) continue;
      if (!best || rank(t.level) > rank(best.level) || (rank(t.level) === rank(best.level) && t.rangeM < best.rangeM)) {
        best = t;
      }
    }
    return best;
  }

  /** Highest-priority RWR threat including BOTH surface SAM emitters and hostile airborne intercept radars. */
  primaryThreat(): RwrThreat | null {
    const rank = (l: RwrThreatLevel) => (l === 'launch' ? 3 : l === 'lock' ? 2 : 1);
    let best: RwrThreat | null = null;
    for (const t of this.threats) {
      if (!best || rank(t.level) > rank(best.level) || (rank(t.level) === rank(best.level) && t.rangeM < best.rangeM)) {
        best = t;
      }
    }
    return best;
  }

  step(
    dt: number,
    host: { pos: Vec3; q: Quat },
    stores: ReadonlyArray<CarriedStore>,
    groundTargets: ReadonlyArray<GroundTarget>,
    airTargets: ReadonlyArray<{
      id: string;
      name: string;
      pos: Vec3;
      /** Airborne radar RWR symbol ('23', '29', '27', '31', 'AI'). Pass `null` for radar-less aircraft (e.g. Yak-38M). */
      symbol?: string | null;
      /** Live onboard STT/track lock state (when provided, replaces legacy range-only heuristic). */
      locking?: boolean;
      /** True while actively illuminating an in-flight SARH missile. */
      launching?: boolean;
      /** Optional radar search visibility range (m). */
      maxRangeM?: number;
      /** Emitter aircraft forward unit vector for directional nose-radar RWR gating. */
      fwd?: Vec3;
      /** Emitter radar half-angle azimuth cone (deg); omits for 360-deg search radars. */
      fovDeg?: number;
    }>,
    env: SensorEnvironment,
    force = false,
    launchingShooters?: ReadonlySet<string>,
    holdFire = false,
    samRadarState?: {
      locking: ReadonlySet<string>;
      launching: ReadonlySet<string>;
      suppressed: ReadonlySet<string>;
      disabled: ReadonlySet<string>;
      managed?: ReadonlySet<string>;
      activeGunLocks?: ReadonlySet<string>;
    },
  ): void {
    if (this.jammerDb(stores) <= 0) this.ecmOn = false;
    this.accumS += dt;
    if (!force && this.accumS < 0.2) return;
    this.accumS = 0;

    const ecmScale = this.ecmOn ? 0.62 : 1.0; // the jammer shortens the range they can lock on from
    const out: RwrThreat[] = [];

    for (const g of groundTargets) {
      const meta = emitterMeta(g);
      if (!meta) continue;
      if (samRadarState && (samRadarState.suppressed.has(g.uid) || samRadarState.disabled.has(g.uid))) continue;
      const shipRadar = NAVAL_RADAR_SPECS[g.type.id];
      const mastZ = shipRadar ? shipRadar.mastHeightM : Math.max(3, g.type.sizeM[2]);
      const ePos = { x: g.pos.x, y: g.pos.y, z: g.pos.z + mastZ };
      const d = sub(ePos, host.pos);
      const R = length(d);
      if (R > meta.rangeM || R < 1) continue;
      const horiz = Math.hypot(d.x, d.y);
      if (horiz > horizonDistanceM(ePos.z, Math.max(0, host.pos.z), K_RADAR)) continue;
      if (env.los && !lineOfSight(env.los, ePos, host.pos, { k: K_RADAR }).clear) continue;

      const body = qRotateInv(host.q, normalize(d));
      const relBearingDeg = Math.atan2(body.y, body.x) / DEG;
      const lockR = meta.lockRangeM * ecmScale;
      const agl = env.los ? Math.max(0, host.pos.z - Math.max(env.los.heightAt(host.pos.x, host.pos.y), 0)) : host.pos.z;
      const lowAltFactor = agl < 90 ? 0.55 : agl < 200 ? 0.8 : 1.0;
      const isLaunching = Boolean(samRadarState?.launching.has(g.uid) || launchingShooters?.has(g.uid));
      const isGunDishLock = g.type.id === 'zsu-23-4' && samRadarState?.activeGunLocks
        ? samRadarState.activeGunLocks.has(g.uid)
        : false;
      const isLocking = (samRadarState?.locking.has(g.uid) ?? false) || isGunDishLock;
      const isManaged = (samRadarState?.managed?.has(g.uid) ?? false)
        || (g.type.id === 'zsu-23-4' && Boolean(samRadarState?.activeGunLocks));
      const level: RwrThreatLevel = holdFire
        ? 'search'
        : isLaunching
          ? 'launch'
          : isLocking
            ? 'lock'
            : isManaged
              ? 'search'
              : lockR > 0 && R < lockR * lowAltFactor
                ? 'lock'
                : 'search';
      out.push({
        id: g.uid,
        symbol: meta.symbol,
        name: g.type.name,
        pos: ePos,
        rangeM: R,
        relBearingDeg,
        level,
        isEmitter: true,
      });
    }

    for (const a of airTargets) {
      if (a.symbol === null) continue;
      const d = sub(a.pos, host.pos);
      const R = length(d);
      const maxR = a.maxRangeM ?? 110_000;
      if (R > maxR || R < 1) continue;
      if (Math.hypot(d.x, d.y) > horizonDistanceM(Math.max(50, a.pos.z), Math.max(20, host.pos.z), K_RADAR)) continue;
      if (env.los && !lineOfSight(env.los, a.pos, host.pos, { k: K_RADAR }).clear) continue;
      if (a.fwd && a.fovDeg !== undefined && !a.locking && !a.launching) {
        const toHost = scale(d, -1 / R);
        const offNoseDeg = Math.acos(clamp(dot(normalize(a.fwd), toHost), -1, 1)) / DEG;
        if (offNoseDeg > a.fovDeg + 8) continue;
      }
      const body = qRotateInv(host.q, normalize(d));
      const relBearingDeg = Math.atan2(body.y, body.x) / DEG;
      const level: RwrThreatLevel = holdFire
        ? 'search'
        : a.launching
          ? 'launch'
          : a.locking !== undefined
            ? (a.locking ? 'lock' : 'search')
            : (R < 28_000 * ecmScale ? 'lock' : 'search');
      out.push({
        id: a.id,
        symbol: a.symbol ?? 'AI',
        name: a.name,
        pos: { ...a.pos },
        rangeM: R,
        relBearingDeg,
        level,
        isEmitter: false,
      });
    }

    out.sort((a, b) => a.rangeM - b.rangeM);
    this.threats = out;
  }
}
