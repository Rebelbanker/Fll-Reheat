import { DEG, dot, length, normalize, qRotate, qRotateInv, sub, type Quat, type Vec3 } from '../vec';
import { K_RADAR, lineOfSight } from '../sensors/lineOfSight';
import { observeRadar, type SensedObject, type SensorEnvironment } from '../sensors/observe';
import type { SeekerSpec } from '../sensors/seeker';
import type { GroundTarget } from '../combat/groundTargets';

// Blue Vixen / Foxhunter-MLU multi-mode airborne radar for the 1986 TSR-2 GR.2 (pure sim, deterministic).
// Supports air-to-air (RWS / TWS / STT for Sky Flash illumination) and air-to-surface (SEA / GMTI) modes,
// driven by the same line-of-sight, curvature, weather, clutter and Doppler-notch physics as the rest of src/sim.

export type RadarMode = 'OFF' | 'RWS' | 'TWS' | 'STT' | 'SEA' | 'GMTI';

export const RADAR_MODES: readonly RadarMode[] = ['RWS', 'TWS', 'STT', 'SEA', 'GMTI', 'OFF'];
export const RADAR_RANGES_NM = [10, 20, 40, 80, 160] as const;

const NM_M = 1852;

/** Blue Vixen / Foxhunter-MLU X-band pulse-Doppler airborne radar specification (estimated 1986 UK upgrade). */
export const BLUE_VIXEN_SPEC: SeekerSpec = {
  kind: 'radar',
  band: 'radar-x',
  fovDeg: 120,
  beamDeg: 3.5,
  gimbalDeg: 60,
  trackRateDegS: 60,
  memoryS: 3.0,
  settleS: 0.25,
  acquireSnr: 0.6,
  loseSnr: 0.3,
  noiseDeg: 0.25,
  refRangeM: 52_000,
  radar: {
    notchMs: 26,
    clutterElevDeg: 2.0,
    maxRangeM: 185_200,
    dopplerGateMs: 18,
    clutterLossDb: 5.5,
  },
};

export interface RadarContact {
  id: string;
  name: string;
  kind: 'air' | 'ground' | 'ship';
  pos: Vec3;
  vel: Vec3;
  rangeM: number;
  /** Azimuth relative to aircraft nose (degrees, + right). */
  azDeg: number;
  /** Elevation relative to aircraft nose (degrees, + up). */
  elDeg: number;
  /** Closing speed (m/s, positive = closing). */
  closingMs: number;
  altitudeM: number;
  snr: number;
  locked: boolean;
  selected: boolean;
}

export interface RadarHost {
  pos: Vec3;
  vel: Vec3;
  q: Quat;
}

export class AirborneRadar {
  mode: RadarMode = 'TWS';
  rangeIndex = 2; // 40 NM default
  contacts: RadarContact[] = [];
  selectedId: string | null = null;
  lockedId: string | null = null;
  /** Scan bar phase (-1..+1 across azimuth), animated for the MFD sweep line. */
  scanPhase = 0;
  private scanDir = 1;
  private accumS = 0;

  get rangeNm(): number {
    return RADAR_RANGES_NM[this.rangeIndex]!;
  }

  get rangeM(): number {
    return this.rangeNm * NM_M;
  }

  get transmitting(): boolean {
    return this.mode !== 'OFF';
  }

  setMode(m: RadarMode): RadarMode {
    this.mode = m;
    if (m === 'OFF') {
      this.contacts = [];
      this.lockedId = null;
    } else if (m !== 'STT') {
      this.lockedId = null;
    }
    return this.mode;
  }

  cycleMode(dir: 1 | -1 = 1): RadarMode {
    const active: RadarMode[] = ['RWS', 'TWS', 'SEA', 'GMTI', 'OFF'];
    const cur = this.mode === 'STT' ? 'TWS' : this.mode;
    const i = Math.max(0, active.indexOf(cur));
    return this.setMode(active[(i + dir + active.length) % active.length]!);
  }

  cycleRange(dir: 1 | -1 = 1): number {
    this.rangeIndex = (this.rangeIndex + dir + RADAR_RANGES_NM.length) % RADAR_RANGES_NM.length;
    return this.rangeNm;
  }

  selectNext(dir: 1 | -1 = 1): RadarContact | null {
    if (this.contacts.length === 0) {
      this.selectedId = null;
      return null;
    }
    const i = this.contacts.findIndex((c) => c.id === this.selectedId);
    const next = i < 0 ? 0 : (i + dir + this.contacts.length) % this.contacts.length;
    this.selectedId = this.contacts[next]!.id;
    return this.contacts[next]!;
  }

  /** Lock the selected contact (entering STT for air targets, or designating surface targets). */
  lockSelected(): RadarContact | null {
    if (this.mode === 'OFF') this.mode = 'TWS';
    const hit = this.contacts.find((c) => c.id === this.selectedId) ?? this.contacts[0] ?? null;
    if (!hit) return null;
    this.selectedId = hit.id;
    this.lockedId = hit.id;
    if (hit.kind === 'air') this.mode = 'STT';
    return hit;
  }

  unlock(): void {
    this.lockedId = null;
    if (this.mode === 'STT') this.mode = 'TWS';
  }

  /** True when radar is actively illuminating `targetId` in STT (required for Sky Flash SARH homing). */
  isIlluminating(targetId: string): boolean {
    return this.mode === 'STT' && this.lockedId === targetId && this.contacts.some((c) => c.id === targetId && c.locked);
  }

  /**
   * Update radar contacts using real line-of-sight, curvature, weather and clutter checks.
   * Updates at 4 Hz to stay cheap even with dozens of theater contacts.
   */
  step(
    dt: number,
    host: RadarHost,
    airTargets: ReadonlyArray<{ id: string; name: string; obj: SensedObject }>,
    groundTargets: ReadonlyArray<GroundTarget>,
    env: SensorEnvironment,
    force = false,
  ): void {
    if (this.mode === 'OFF') {
      this.contacts = [];
      this.lockedId = null;
      return;
    }
    // Sweep bar oscillation (~1.6 s across 120° cone).
    this.scanPhase += this.scanDir * dt * 1.25;
    if (this.scanPhase > 1) { this.scanPhase = 1; this.scanDir = -1; }
    else if (this.scanPhase < -1) { this.scanPhase = -1; this.scanDir = 1; }

    this.accumS += dt;
    if (!force && this.accumS < 0.25) return;
    this.accumS = 0;

    const maxR = Math.min(this.rangeM, BLUE_VIXEN_SPEC.radar!.maxRangeM);
    const halfCone = BLUE_VIXEN_SPEC.gimbalDeg;
    const found: RadarContact[] = [];

    if (this.mode === 'RWS' || this.mode === 'TWS' || this.mode === 'STT') {
      for (const t of airTargets) {
        const d = sub(t.obj.pos, host.pos);
        const R = length(d);
        if (R < 100 || R > maxR) continue;
        const body = qRotateInv(host.q, normalize(d));
        if (body.x <= 0) continue;
        const azDeg = Math.atan2(body.y, body.x) / DEG;
        const elDeg = Math.atan2(-body.z, Math.hypot(body.x, body.y)) / DEG;
        if (Math.abs(azDeg) > halfCone || Math.abs(elDeg) > halfCone) continue;

        const det = observeRadar(BLUE_VIXEN_SPEC, host.pos, host.vel, t.obj, env, false);
        const minSnr = this.lockedId === t.id ? BLUE_VIXEN_SPEC.loseSnr : BLUE_VIXEN_SPEC.acquireSnr;
        if (det.obs.blocked !== null || det.obs.snr < minSnr) continue;

        const dir = normalize(d);
        const closingMs = -dot(sub(t.obj.vel, host.vel), dir);
        found.push({
          id: t.id,
          name: t.name,
          kind: 'air',
          pos: { ...t.obj.pos },
          vel: { ...t.obj.vel },
          rangeM: R,
          azDeg,
          elDeg,
          closingMs,
          altitudeM: t.obj.pos.z,
          snr: det.obs.snr,
          locked: this.mode === 'STT' && this.lockedId === t.id,
          selected: this.selectedId === t.id,
        });
      }
      if (this.mode === 'STT' && (!this.lockedId || !found.some((c) => c.id === this.lockedId))) {
        this.lockedId = null;
        this.mode = 'TWS';
      }
    } else {
      // Air-to-surface modes: SEA (maritime / hostile warships) and GMTI (hostile ground vehicles, SAMs, radars, structures).
      for (const g of groundTargets) {
        if (g.destroyed || g.type.scoring || g.type.faction === 'nato') continue;
        const isShip = g.type.kind === 'ship';
        if (this.mode === 'SEA' && !isShip) continue;

        const targetPos = { x: g.pos.x, y: g.pos.y, z: g.pos.z + Math.max(2, g.type.sizeM[2] * 0.5) };
        const d = sub(targetPos, host.pos);
        const R = length(d);
        if (R < 200 || R > maxR) continue;
        const body = qRotateInv(host.q, normalize(d));
        if (body.x <= 0) continue;
        const azDeg = Math.atan2(body.y, body.x) / DEG;
        const elDeg = Math.atan2(-body.z, Math.hypot(body.x, body.y)) / DEG;
        if (Math.abs(azDeg) > halfCone || Math.abs(elDeg) > halfCone) continue;

        if (env.los && !lineOfSight(env.los, host.pos, targetPos, { k: K_RADAR }).clear) continue;
        const area = isShip ? Math.max(120, g.type.sizeM[0] * g.type.sizeM[2] * 0.5) : Math.max(8, g.type.sizeM[0] * g.type.sizeM[1] * 0.25);
        const refR = isShip ? 90_000 : this.mode === 'SEA' ? 55_000 : 28_000;
        const snr = area / Math.max((R / refR) ** 4, 1e-6);
        if (snr < 0.4) continue;

        const dir = normalize(d);
        const closingMs = dot(host.vel, dir);
        found.push({
          id: g.uid,
          name: g.type.name,
          kind: isShip ? 'ship' : 'ground',
          pos: targetPos,
          vel: { x: 0, y: 0, z: 0 },
          rangeM: R,
          azDeg,
          elDeg,
          closingMs,
          altitudeM: g.pos.z,
          snr,
          locked: this.lockedId === g.uid,
          selected: this.selectedId === g.uid,
        });
      }
    }

    found.sort((a, b) => a.rangeM - b.rangeM);
    if (this.selectedId && !found.some((c) => c.id === this.selectedId)) {
      this.selectedId = found[0]?.id ?? null;
    } else if (!this.selectedId && found.length > 0) {
      this.selectedId = found[0]!.id;
    }
    for (const c of found) {
      c.selected = c.id === this.selectedId;
      c.locked = this.lockedId === c.id;
    }
    this.contacts = found;
  }
}

/** World-space direction of a radar's nose boresight (helper for tests & HUD). */
export const radarBoresight = (q: Quat): Vec3 => normalize(qRotate(q, { x: 1, y: 0, z: 0 }));
