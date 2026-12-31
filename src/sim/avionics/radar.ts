import { DEG, dot, length, normalize, qRotate, qRotateInv, scale, sub, type Quat, type Vec3 } from '../vec';
import type { AircraftSpec, UnifiedRadarSpec } from '../aircraft';
import { registeredAircraftSpec } from '../aircraftRegistry';
import { K_RADAR, horizonDistanceM, lineOfSight } from '../sensors/lineOfSight';
import { observeRadar, type SensedObject, type SensorEnvironment } from '../sensors/observe';
import { transmission } from '../sensors/transmission';
import type { SeekerSpec } from '../sensors/seeker';
import { isIdleBridge } from '../combat/bridges';
import { isCivilShip, type GroundTarget } from '../combat/groundTargets';

// Blue Vixen / Foxhunter-MLU multi-mode airborne radar for the 1986 TSR-2 GR.4 (pure sim, deterministic).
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

export interface PlayerRadarProfile {
  aircraftId: string;
  name: string;
  spec: SeekerSpec;
  supportedModes: readonly RadarMode[];
  /** Highest allowed index in `RADAR_RANGES_NM` (2 = 40 NM, 3 = 80 NM, 4 = 160 NM). */
  maxRangeIndex: number;
  /** Half-angle vertical elevation scan limit (degrees). */
  elGimbalDeg?: number;
}

const DEFAULT_RADAR_PROFILE: PlayerRadarProfile = {
  aircraftId: 'tsr2',
  name: 'Blue Vixen',
  spec: BLUE_VIXEN_SPEC,
  supportedModes: ['RWS', 'TWS', 'STT', 'SEA', 'GMTI', 'OFF'],
  maxRangeIndex: 4,
  elGimbalDeg: 35,
};

/** Synthesize a full player airborne radar profile directly from an aircraft's modular `avionics.json` `radar` specification. */
export function playerRadarProfileFromSpec(aircraftId: string, radar: UnifiedRadarSpec): PlayerRadarProfile {
  const p = radar.player;
  const maxRangeNm = radar.maxRangeM / NM_M;
  const autoMaxIdx = maxRangeNm >= 135 ? 4 : maxRangeNm >= 65 ? 3 : maxRangeNm >= 32 ? 2 : 1;
  const isPulseDoppler = radar.lookDownClutterDb <= 20;
  const supportedModes: readonly RadarMode[] = p?.supportedModes ?? (isPulseDoppler ? ['RWS', 'TWS', 'STT', 'OFF'] : ['RWS', 'STT', 'OFF']);
  const seekerRefRangeM = p?.seekerRefRangeM ?? Math.round(radar.refRangeM / 1.531);
  return {
    aircraftId,
    name: radar.name,
    supportedModes,
    maxRangeIndex: p?.maxRangeIndex ?? autoMaxIdx,
    elGimbalDeg: p?.elGimbalDeg ?? radar.elFovDeg ?? 30,
    spec: {
      kind: 'radar',
      band: 'radar-x',
      fovDeg: radar.fovDeg * 2,
      beamDeg: p?.beamDeg ?? (isPulseDoppler ? 3.5 : 4.4),
      gimbalDeg: radar.fovDeg,
      trackRateDegS: p?.trackRateDegS ?? (isPulseDoppler ? 52 : 38),
      memoryS: isPulseDoppler ? 2.6 : 1.6,
      settleS: isPulseDoppler ? 0.3 : 0.42,
      acquireSnr: p?.acquireSnr ?? (isPulseDoppler ? 0.7 : 0.88),
      loseSnr: p?.loseSnr ?? (isPulseDoppler ? 0.35 : 0.44),
      noiseDeg: isPulseDoppler ? 0.3 : 0.5,
      refRangeM: seekerRefRangeM,
      radar: {
        notchMs: radar.notchMs,
        clutterElevDeg: isPulseDoppler ? 2.3 : 3.2,
        maxRangeM: radar.maxRangeM,
        dopplerGateMs: p?.dopplerGateMs ?? Math.max(16, Math.round(radar.notchMs * 0.78)),
        clutterLossDb: p?.clutterLossDb ?? Math.max(4.5, Math.round(radar.lookDownClutterDb * 0.52 * 10) / 10),
        ...(p?.multipathAltM !== undefined ? { multipathAltM: p.multipathAltM, multipathNoiseDeg: 2.2 } : {}),
      },
    },
  };
}

const radarProfileRegistry = new Map<string, PlayerRadarProfile>([['tsr2', DEFAULT_RADAR_PROFILE]]);

/** Register a custom airborne radar profile for new aircraft or expansion packs. */
export function registerPlayerRadarProfile(profile: PlayerRadarProfile): void {
  radarProfileRegistry.set(profile.aircraftId, profile);
}

export function unregisterPlayerRadarProfile(aircraftId: string): void {
  radarProfileRegistry.delete(aircraftId);
}

/** Return authentic player airborne radar profile (checks `spec.avionics.radarProfileId` / `spec.avionics.radar` first, defaults to Blue Vixen). */
export function playerRadarProfileFor(aircraftId?: string | null, spec?: AircraftSpec): PlayerRadarProfile {
  const resolvedSpec = spec ?? registeredAircraftSpec(aircraftId);
  const overrideId = resolvedSpec?.avionics?.radarProfileId;
  if (overrideId) {
    const byOverride = radarProfileRegistry.get(overrideId);
    if (byOverride) return byOverride;
  }
  if (aircraftId) {
    const byId = radarProfileRegistry.get(aircraftId);
    if (byId) return byId;
  }
  if (resolvedSpec?.avionics?.radar) {
    return playerRadarProfileFromSpec(resolvedSpec.id, resolvedSpec.avionics.radar);
  }
  return radarProfileRegistry.get('tsr2') ?? DEFAULT_RADAR_PROFILE;
}

export interface RadarContact {
  id: string;
  name: string;
  kind: 'air' | 'ground' | 'ship';
  /** A civilian ship: never selected unless the pilot steps to it. */
  civil?: boolean;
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

export interface RadarJammingStrobe {
  azDeg: number;
  halfWidthDeg: number;
  name: string;
}

export class AirborneRadar {
  readonly profile: PlayerRadarProfile;
  mode: RadarMode = 'TWS';
  private _rangeIndex = 2; // 40 NM default
  contacts: RadarContact[] = [];
  /** Active standoff EW jamming strobes cutting across the forward scan cone (e.g. Tu-16K Badger-H). */
  jammingStrobes: RadarJammingStrobe[] = [];
  selectedId: string | null = null;
  lockedId: string | null = null;
  /** Scan bar phase (-1..+1 across azimuth), animated for the MFD sweep line. */
  scanPhase = 0;
  private scanDir = 1;
  private accumS = 0;

  constructor(aircraftId?: string | null, spec?: AircraftSpec) {
    this.profile = playerRadarProfileFor(aircraftId, spec);
    this.mode = this.profile.supportedModes.includes('TWS') ? 'TWS' : 'RWS';
    this._rangeIndex = Math.min(2, this.profile.maxRangeIndex);
  }

  get rangeIndex(): number {
    return this._rangeIndex;
  }

  set rangeIndex(v: number) {
    const idx = Math.floor(Number.isFinite(v) ? v : 2);
    this._rangeIndex = Math.max(0, Math.min(idx, this.profile.maxRangeIndex));
  }

  setRangeIndex(v: number): number {
    this.rangeIndex = v;
    return this.rangeNm;
  }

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
    let targetMode = m;
    if (!this.profile.supportedModes.includes(targetMode)) {
      if (targetMode === 'TWS' && this.profile.supportedModes.includes('RWS')) {
        targetMode = 'RWS';
      } else {
        return this.mode;
      }
    }
    this.mode = targetMode;
    if (targetMode === 'OFF') {
      this.contacts = [];
      this.jammingStrobes = [];
      this.lockedId = null;
    } else if (targetMode !== 'STT') {
      this.lockedId = null;
    }
    return this.mode;
  }

  cycleMode(dir: 1 | -1 = 1): RadarMode {
    const active = (['RWS', 'TWS', 'SEA', 'GMTI', 'OFF'] as const).filter((m) => this.profile.supportedModes.includes(m));
    const fallback = this.profile.supportedModes.includes('TWS') ? 'TWS' : 'RWS';
    const cur = this.mode === 'STT' ? fallback : this.mode;
    const i = Math.max(0, active.indexOf(cur));
    return this.setMode(active[(i + dir + active.length) % active.length]!);
  }

  cycleRange(dir: 1 | -1 = 1): number {
    const count = Math.min(RADAR_RANGES_NM.length, this.profile.maxRangeIndex + 1);
    this.rangeIndex = (this.rangeIndex + dir + count) % count;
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
    if (this.mode === 'OFF') {
      this.mode = this.profile.supportedModes.includes('TWS') ? 'TWS' : 'RWS';
    }
    const hit = this.contacts.find((c) => c.id === this.selectedId) ?? this.contacts.find((c) => !c.civil) ?? null;
    if (!hit) return null;
    this.selectedId = hit.id;
    this.lockedId = hit.id;
    for (const c of this.contacts) c.locked = c.id === hit.id;
    if (hit.kind === 'air') this.mode = 'STT';
    return hit;
  }

  unlock(): void {
    this.lockedId = null;
    for (const c of this.contacts) c.locked = false;
    if (this.mode === 'STT') {
      this.mode = this.profile.supportedModes.includes('TWS') ? 'TWS' : 'RWS';
    }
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
    jammers: ReadonlyArray<{ id: string; pos: Vec3; powerDb: number }> = [],
  ): void {
    if (this.mode === 'OFF') {
      this.contacts = [];
      this.jammingStrobes = [];
      this.lockedId = null;
      return;
    }
    // Sweep bar oscillation (~1.6 s across scan cone).
    this.scanPhase += this.scanDir * dt * 1.25;
    if (this.scanPhase > 1) { this.scanPhase = 1; this.scanDir = -1; }
    else if (this.scanPhase < -1) { this.scanPhase = -1; this.scanDir = 1; }

    this.accumS += dt;
    if (!force && this.accumS < 0.25) return;
    this.accumS = 0;

    const spec = this.profile.spec;
    const maxR = Math.min(this.rangeM, spec.radar!.maxRangeM);
    const halfCone = spec.gimbalDeg;
    const elCone = this.profile.elGimbalDeg ?? halfCone;
    const found: RadarContact[] = [];
    const jamCos = Math.cos(18 * DEG);
    const strobes: RadarJammingStrobe[] = [];
    for (const jm of jammers) {
      const jv = sub(jm.pos, host.pos);
      const jDist = length(jv);
      if (jDist < 200 || jDist > 160_000) continue;
      if (env.los && !lineOfSight(env.los, host.pos, jm.pos, { k: K_RADAR }).clear) continue;
      const jBody = qRotateInv(host.q, scale(jv, 1 / jDist));
      if (jBody.x <= 0) continue;
      const azDeg = Math.atan2(jBody.y, jBody.x) / DEG;
      if (Math.abs(azDeg) <= halfCone + 18) {
        strobes.push({ azDeg, halfWidthDeg: 18, name: jm.id });
      }
    }
    this.jammingStrobes = strobes;
    const jamAtten = (tgtPos: Vec3): number => {
      if (jammers.length === 0) return 1;
      const tgtDir = normalize(sub(tgtPos, host.pos));
      let factor = 1;
      for (const jm of jammers) {
        const jv = sub(jm.pos, host.pos);
        if (length(jv) > 160_000) continue;
        if (env.los && !lineOfSight(env.los, host.pos, jm.pos, { k: K_RADAR }).clear) continue;
        if (dot(tgtDir, normalize(jv)) >= jamCos) {
          factor *= 10 ** (-jm.powerDb / 10);
        }
      }
      return factor;
    };

    if (this.mode === 'RWS' || this.mode === 'TWS' || this.mode === 'STT') {
      for (const t of airTargets) {
        const d = sub(t.obj.pos, host.pos);
        const R = length(d);
        if (R < 100 || R > maxR) continue;
        const body = qRotateInv(host.q, normalize(d));
        if (body.x <= 0) continue;
        const azDeg = Math.atan2(body.y, body.x) / DEG;
        const elDeg = Math.atan2(-body.z, Math.hypot(body.x, body.y)) / DEG;
        if (Math.abs(azDeg) > halfCone || Math.abs(elDeg) > elCone) continue;

        const det = observeRadar(spec, host.pos, host.vel, t.obj, env, false);
        const minSnr = this.lockedId === t.id ? spec.loseSnr : spec.acquireSnr;
        const effSnr = det.obs.snr * jamAtten(t.obj.pos);
        if (det.obs.blocked !== null || effSnr < minSnr) continue;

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
          snr: effSnr,
          locked: this.mode === 'STT' && this.lockedId === t.id,
          selected: this.selectedId === t.id,
        });
      }
      if (this.mode === 'STT' && (!this.lockedId || !found.some((c) => c.id === this.lockedId))) {
        this.lockedId = null;
        this.mode = this.profile.supportedModes.includes('TWS') ? 'TWS' : 'RWS';
      }
    } else {
      // Air-to-surface modes: SEA (maritime / hostile warships) and GMTI (hostile ground vehicles, SAMs, radars, structures).
      for (const g of groundTargets) {
        if (g.destroyed || g.type.scoring || g.type.faction === 'nato' || isIdleBridge(g)) continue;
        const isShip = g.type.kind === 'ship';
        if (this.mode === 'SEA' && !isShip) continue;

        const targetPos = { x: g.pos.x, y: g.pos.y, z: g.pos.z + Math.max(2, g.type.sizeM[2] * 0.5) };
        const d = sub(targetPos, host.pos);
        const R = length(d);
        if (R < 200 || R > maxR) continue;
        const horiz = Math.hypot(d.x, d.y);
        if (horiz > horizonDistanceM(Math.max(20, host.pos.z), Math.max(4, targetPos.z), K_RADAR)) continue;
        const body = qRotateInv(host.q, normalize(d));
        if (body.x <= 0) continue;
        const azDeg = Math.atan2(body.y, body.x) / DEG;
        const elDeg = Math.atan2(-body.z, Math.hypot(body.x, body.y)) / DEG;
        if (Math.abs(azDeg) > halfCone || Math.abs(elDeg) > elCone) continue;

        if (env.los && !lineOfSight(env.los, host.pos, targetPos, { k: K_RADAR }).clear) continue;
        const area = isShip ? Math.max(120, g.type.sizeM[0] * g.type.sizeM[2] * 0.5) : Math.max(8, g.type.sizeM[0] * g.type.sizeM[1] * 0.25);
        const refR = isShip ? 90_000 : this.mode === 'SEA' ? 55_000 : 28_000;
        const trans = transmission(env.air, host.pos, targetPos, 'radar-x');
        let snr = (area / Math.max((R / refR) ** 4, 1e-6)) * trans.t * trans.t * jamAtten(targetPos);
        const rain = env.air ? Math.min(1, env.air.rainMmH(targetPos.x, targetPos.y, targetPos.z) / 25) : 0;
        const grazingDeg = Math.asin(Math.max(0, (host.pos.z - targetPos.z) / Math.max(R, 1))) / DEG;
        if (grazingDeg < 3.0) {
          snr *= 10 ** (-((isShip ? 4.0 : 5.0) * (1 - grazingDeg / 3.0) * (0.5 + 0.5 * rain)) / 10);
        }
        if (this.mode === 'GMTI' && g.scoot?.active) {
          snr *= 2.5;
        }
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
          ...(isCivilShip(g) ? { civil: true } : {}),
        });
      }
    }

    found.sort((a, b) => a.rangeM - b.rangeM);
    if (this.selectedId && !found.some((c) => c.id === this.selectedId)) {
      this.selectedId = found.find((c) => !c.civil)?.id ?? null;
    } else if (!this.selectedId) {
      this.selectedId = found.find((c) => !c.civil)?.id ?? null;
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
