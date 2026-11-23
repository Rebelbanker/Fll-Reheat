import { DEG, length, normalize, qRotateInv, sub, type Quat, type Vec3 } from '../vec';
import { K_RADAR, lineOfSight } from '../sensors/lineOfSight';
import type { SensorEnvironment } from '../sensors/observe';
import type { CarriedStore } from '../weapons';
import type { GroundTarget } from '../combat/groundTargets';
import { SOVIET_VESSEL_SPECS } from '../combat/navalSpecs';

// Sky Guardian 200 Radar Warning Receiver (RWR) & Marconi Sky Shadow ECM Jammer (pure sim, deterministic).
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
  if (t.destroyed || t.type.faction === 'nato') return null;
  const id = t.type.id;
  const ship = SOVIET_VESSEL_SPECS[id];
  if (ship) {
    if (!ship.rwrSymbol || ship.searchRadarRangeM <= 0) return null;
    return { symbol: ship.rwrSymbol, rangeM: ship.searchRadarRangeM, lockRangeM: ship.lockRadarRangeM };
  }
  if (id === 'sa-10-radar' || id === 'sa-10-tel') return { symbol: '10', rangeM: 140_000, lockRangeM: 75_000 };
  if (id === 'sa-11-radar' || id === 'sa-11-telar') return { symbol: '11', rangeM: 85_000, lockRangeM: 32_000 };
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

  /** Highest dB jamming power among carried ECM pods (0 if no Sky Shadow pod is mounted). */
  podEcmDb(stores: ReadonlyArray<CarriedStore>): number {
    let best = 0;
    for (const s of stores) {
      const db = s.weapon.pod?.ecmDb ?? 0;
      if (db > best) best = db;
    }
    return best;
  }

  /** Current active ECM attenuation in dB (0 when off or no ECM pod is carried). */
  activeEcmDb(stores: ReadonlyArray<CarriedStore>): number {
    return this.ecmOn ? this.podEcmDb(stores) : 0;
  }

  toggleEcm(stores: ReadonlyArray<CarriedStore>, ecmName = 'Sky Shadow'): { ok: boolean; on: boolean; message: string } {
    const db = this.podEcmDb(stores);
    if (db <= 0) {
      this.ecmOn = false;
      return { ok: false, on: false, message: `No ${ecmName} ECM pod fitted on current loadout` };
    }
    this.ecmOn = !this.ecmOn;
    return {
      ok: true,
      on: this.ecmOn,
      message: this.ecmOn ? `${ecmName} ECM: TRANSMITTING (-${db} dB X-band)` : `${ecmName} ECM: STANDBY`,
    };
  }

  /** Activate ECM if fitted and currently standby (used by WSO/RIO Auto-Defense). Returns true if newly switched ON. */
  ensureEcmOn(stores: ReadonlyArray<CarriedStore>): boolean {
    if (this.ecmOn || this.podEcmDb(stores) <= 0) return false;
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

  step(
    dt: number,
    host: { pos: Vec3; q: Quat },
    stores: ReadonlyArray<CarriedStore>,
    groundTargets: ReadonlyArray<GroundTarget>,
    airTargets: ReadonlyArray<{ id: string; name: string; pos: Vec3 }>,
    env: SensorEnvironment,
    force = false,
    launchingShooters?: ReadonlySet<string>,
    holdFire = false,
  ): void {
    if (this.podEcmDb(stores) <= 0) this.ecmOn = false;
    this.accumS += dt;
    if (!force && this.accumS < 0.2) return;
    this.accumS = 0;

    const ecmScale = this.ecmOn ? 0.62 : 1.0; // Sky Shadow reduces hostile lock range significantly
    const out: RwrThreat[] = [];

    for (const g of groundTargets) {
      const meta = emitterMeta(g);
      if (!meta) continue;
      const ePos = { x: g.pos.x, y: g.pos.y, z: g.pos.z + Math.max(3, g.type.sizeM[2]) };
      const d = sub(ePos, host.pos);
      const R = length(d);
      if (R > meta.rangeM || R < 1) continue;
      if (env.los && !lineOfSight(env.los, ePos, host.pos, { k: K_RADAR }).clear) continue;

      const body = qRotateInv(host.q, normalize(d));
      const relBearingDeg = Math.atan2(body.y, body.x) / DEG;
      const lockR = meta.lockRangeM * ecmScale;
      const agl = env.los ? Math.max(0, host.pos.z - Math.max(env.los.heightAt(host.pos.x, host.pos.y), 0)) : host.pos.z;
      const lowAltFactor = agl < 90 ? 0.55 : agl < 200 ? 0.8 : 1.0;
      const level: RwrThreatLevel = holdFire
        ? 'search'
        : launchingShooters?.has(g.uid)
          ? 'launch'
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
      const d = sub(a.pos, host.pos);
      const R = length(d);
      if (R > 110_000 || R < 1) continue;
      if (env.los && !lineOfSight(env.los, a.pos, host.pos, { k: K_RADAR }).clear) continue;
      const body = qRotateInv(host.q, normalize(d));
      const relBearingDeg = Math.atan2(body.y, body.x) / DEG;
      out.push({
        id: a.id,
        symbol: 'AI',
        name: a.name,
        pos: { ...a.pos },
        rangeM: R,
        relBearingDeg,
        level: R < 28_000 * ecmScale ? 'lock' : 'search',
        isEmitter: false,
      });
    }

    out.sort((a, b) => a.rangeM - b.rangeM);
    this.threats = out;
  }
}
