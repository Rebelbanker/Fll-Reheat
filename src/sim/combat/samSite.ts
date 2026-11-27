import { DEG, add, cross, dot, length, normalize, qRotateInv, scale, sub, type Vec3 } from '../vec';
import { observeRadar, type SensedObject, type SensorEnvironment } from '../sensors/observe';
import type { SeekerSpec } from '../sensors/seeker';
import { closestApproach, newMissileFlight, pnCommand, stepMissileFlight, type MissileFlightSpec, type MissileFlightState } from './missileFlight';
import type { GroundTarget } from './groundTargets';
import type { Rng } from '../battle/rng';
import type { Decoy } from '../countermeasures';

// Live hostile Soviet ground SAM batteries & warship air-defence systems (pure sim, deterministic).
// Uses observeRadar() so Earth curvature, Iceland terrain masking, low-altitude clutter, rain, multipath,
// Sky Shadow ECM, chaff and Doppler notching all genuinely defeat SAM locks and incoming missiles.

export interface SamSystemSpec {
  id: string;
  name: string;
  symbol: string;
  /** Radar unit typeId that must survive for this launcher to fire (null for self-contained TELARs & ships). */
  requiresRadarType: string | null;
  minRangeM: number;
  maxRangeM: number;
  /** Lock settle time before launch at Normal difficulty (seconds). */
  lockTimeS: number;
  reloadS: number;
  ammo: number;
  radar: SeekerSpec;
  flight: MissileFlightSpec;
  proximityM: number;
  warheadDamage: number;
}

const SAM_CATALOG: Record<string, SamSystemSpec> = {
  'sa-10-tel': {
    id: 'sa-10', name: 'SA-10 Grumble (5V55R)', symbol: '10', requiresRadarType: 'sa-10-radar',
    minRangeM: 3000, maxRangeM: 68_000, lockTimeS: 4.5, reloadS: 14, ammo: 4,
    radar: {
      kind: 'radar', band: 'radar-x', fovDeg: 360, gimbalDeg: 90, trackRateDegS: 40, memoryS: 2.5, settleS: 0.4,
      acquireSnr: 1.0, loseSnr: 0.45, noiseDeg: 0.25, refRangeM: 65_000,
      radar: { notchMs: 28, clutterElevDeg: 2.0, maxRangeM: 80_000, dopplerGateMs: 18, clutterLossDb: 7, multipathAltM: 60, multipathNoiseDeg: 1.6, minAltM: 25 },
    },
    flight: { launchMassKg: 1480, propellantKg: 860, boostThrustN: 165_000, boostTimeS: 9.0, sustainThrustN: 0, sustainTimeS: 0, refAreaM2: 0.20, cdMach: [[0, 0.4], [1, 0.8], [4, 0.55]], cnAlphaPerRad: 22, cnMax: 12, maxG: 20, navGain: 3.8, maxFlightS: 65, minSpeedMs: 260 },
    proximityM: 24, warheadDamage: 95,
  },
  'sa-11-telar': {
    id: 'sa-11', name: 'SA-11 Gadfly (9M38)', symbol: '11', requiresRadarType: null,
    minRangeM: 2500, maxRangeM: 32_000, lockTimeS: 5.0, reloadS: 16, ammo: 4,
    radar: {
      kind: 'radar', band: 'radar-x', fovDeg: 360, gimbalDeg: 90, trackRateDegS: 35, memoryS: 2.0, settleS: 0.5,
      acquireSnr: 1.0, loseSnr: 0.5, noiseDeg: 0.3, refRangeM: 38_000,
      radar: { notchMs: 25, clutterElevDeg: 2.5, maxRangeM: 42_000, dopplerGateMs: 16, clutterLossDb: 9, multipathAltM: 75, multipathNoiseDeg: 1.9, minAltM: 30 },
    },
    flight: { launchMassKg: 690, propellantKg: 330, boostThrustN: 72_000, boostTimeS: 5.5, sustainThrustN: 18_000, sustainTimeS: 8.5, refAreaM2: 0.125, cdMach: [[0, 0.42], [1, 0.85], [3, 0.6]], cnAlphaPerRad: 20, cnMax: 11, maxG: 18, navGain: 3.6, maxFlightS: 45, minSpeedMs: 220 },
    proximityM: 18, warheadDamage: 80,
  },
  'sa-6-tel': {
    id: 'sa-6', name: 'SA-6 Gainful (3M9)', symbol: '6', requiresRadarType: 'sa-6-radar',
    minRangeM: 3500, maxRangeM: 24_000, lockTimeS: 6.0, reloadS: 18, ammo: 3,
    radar: {
      kind: 'radar', band: 'radar-x', fovDeg: 360, gimbalDeg: 90, trackRateDegS: 30, memoryS: 1.8, settleS: 0.6,
      acquireSnr: 1.0, loseSnr: 0.5, noiseDeg: 0.35, refRangeM: 30_000,
      radar: { notchMs: 30, clutterElevDeg: 3.0, maxRangeM: 34_000, dopplerGateMs: 20, clutterLossDb: 11, multipathAltM: 95, multipathNoiseDeg: 2.2, minAltM: 45 },
    },
    flight: { launchMassKg: 599, propellantKg: 249, boostThrustN: 58_000, boostTimeS: 4.5, sustainThrustN: 16_000, sustainTimeS: 14, refAreaM2: 0.088, cdMach: [[0, 0.45], [1, 0.85], [2.8, 0.62]], cnAlphaPerRad: 18, cnMax: 10, maxG: 15, navGain: 3.4, maxFlightS: 40, minSpeedMs: 210 },
    proximityM: 16, warheadDamage: 72,
  },
  'sa-8-telar': {
    id: 'sa-8', name: 'SA-8 Gecko (9M33)', symbol: '8', requiresRadarType: null,
    minRangeM: 1500, maxRangeM: 12_000, lockTimeS: 4.5, reloadS: 12, ammo: 6,
    radar: {
      kind: 'radar', band: 'radar-x', fovDeg: 360, gimbalDeg: 90, trackRateDegS: 40, memoryS: 1.5, settleS: 0.5,
      acquireSnr: 1.0, loseSnr: 0.5, noiseDeg: 0.35, refRangeM: 18_000,
      radar: { notchMs: 22, clutterElevDeg: 2.5, maxRangeM: 20_000, clutterLossDb: 8, multipathAltM: 55, multipathNoiseDeg: 1.8, minAltM: 25 },
    },
    flight: { launchMassKg: 130, propellantKg: 48, boostThrustN: 22_000, boostTimeS: 2.5, sustainThrustN: 4200, sustainTimeS: 9.0, refAreaM2: 0.034, cdMach: [[0, 0.45], [1, 0.88], [2.4, 0.65]], cnAlphaPerRad: 20, cnMax: 10, maxG: 18, navGain: 3.5, maxFlightS: 24, minSpeedMs: 170 },
    proximityM: 12, warheadDamage: 55,
  },
  'ship-kirov': {
    id: 'sa-n-6', name: 'Kirov S-300F Fort (SA-N-6)', symbol: 'KR', requiresRadarType: null,
    minRangeM: 3500, maxRangeM: 72_000, lockTimeS: 4.5, reloadS: 10, ammo: 12,
    radar: {
      kind: 'radar', band: 'radar-x', fovDeg: 360, gimbalDeg: 90, trackRateDegS: 40, memoryS: 2.5, settleS: 0.4,
      acquireSnr: 1.0, loseSnr: 0.45, noiseDeg: 0.25, refRangeM: 74_000,
      radar: { notchMs: 28, clutterElevDeg: 2.0, maxRangeM: 88_000, dopplerGateMs: 18, clutterLossDb: 8, multipathAltM: 60, multipathNoiseDeg: 1.7, minAltM: 25 },
    },
    flight: { launchMassKg: 1480, propellantKg: 860, boostThrustN: 165_000, boostTimeS: 9.0, sustainThrustN: 0, sustainTimeS: 0, refAreaM2: 0.20, cdMach: [[0, 0.4], [1, 0.8], [4, 0.55]], cnAlphaPerRad: 22, cnMax: 12, maxG: 20, navGain: 3.8, maxFlightS: 65, minSpeedMs: 260 },
    proximityM: 24, warheadDamage: 95,
  },
  'ship-slava': {
    id: 'sa-n-6', name: 'Slava S-300F Fort (SA-N-6)', symbol: 'SL', requiresRadarType: null,
    minRangeM: 3500, maxRangeM: 68_000, lockTimeS: 4.8, reloadS: 11, ammo: 10,
    radar: {
      kind: 'radar', band: 'radar-x', fovDeg: 360, gimbalDeg: 90, trackRateDegS: 40, memoryS: 2.5, settleS: 0.4,
      acquireSnr: 1.0, loseSnr: 0.45, noiseDeg: 0.25, refRangeM: 70_000,
      radar: { notchMs: 28, clutterElevDeg: 2.0, maxRangeM: 84_000, dopplerGateMs: 18, clutterLossDb: 8, multipathAltM: 60, multipathNoiseDeg: 1.7, minAltM: 25 },
    },
    flight: { launchMassKg: 1480, propellantKg: 860, boostThrustN: 165_000, boostTimeS: 9.0, sustainThrustN: 0, sustainTimeS: 0, refAreaM2: 0.20, cdMach: [[0, 0.4], [1, 0.8], [4, 0.55]], cnAlphaPerRad: 22, cnMax: 12, maxG: 20, navGain: 3.8, maxFlightS: 65, minSpeedMs: 260 },
    proximityM: 24, warheadDamage: 95,
  },
  'ship-sovremenny': {
    id: 'sa-n-7', name: 'Sovremenny M-22 Uragan (SA-N-7)', symbol: 'SV', requiresRadarType: null,
    minRangeM: 2500, maxRangeM: 28_000, lockTimeS: 4.5, reloadS: 12, ammo: 8,
    radar: {
      kind: 'radar', band: 'radar-x', fovDeg: 360, gimbalDeg: 90, trackRateDegS: 38, memoryS: 2.0, settleS: 0.5,
      acquireSnr: 1.0, loseSnr: 0.5, noiseDeg: 0.3, refRangeM: 35_000,
      radar: { notchMs: 25, clutterElevDeg: 2.2, maxRangeM: 38_000, dopplerGateMs: 16, clutterLossDb: 9, multipathAltM: 65, multipathNoiseDeg: 1.8, minAltM: 18 },
    },
    flight: { launchMassKg: 690, propellantKg: 330, boostThrustN: 72_000, boostTimeS: 5.5, sustainThrustN: 18_000, sustainTimeS: 8.5, refAreaM2: 0.125, cdMach: [[0, 0.42], [1, 0.85], [3, 0.6]], cnAlphaPerRad: 20, cnMax: 11, maxG: 18, navGain: 3.6, maxFlightS: 45, minSpeedMs: 220 },
    proximityM: 18, warheadDamage: 78,
  },
  'ship-kiev': {
    // Authentic 1986 M-11 Shtorm (SA-N-3 Goblet): 100 m minimum altitude floor — TSR-2 TFR sea-skimming under-flies it!
    id: 'sa-n-3', name: 'Kiev M-11 Shtorm (SA-N-3)', symbol: 'KV', requiresRadarType: null,
    minRangeM: 3000, maxRangeM: 34_000, lockTimeS: 5.5, reloadS: 16, ammo: 8,
    radar: {
      kind: 'radar', band: 'radar-x', fovDeg: 360, gimbalDeg: 90, trackRateDegS: 30, memoryS: 2.0, settleS: 0.5,
      acquireSnr: 1.0, loseSnr: 0.5, noiseDeg: 0.35, refRangeM: 40_000,
      radar: { notchMs: 26, clutterElevDeg: 3.0, maxRangeM: 44_000, clutterLossDb: 11, multipathAltM: 120, multipathNoiseDeg: 2.3, minAltM: 100 },
    },
    flight: { launchMassKg: 550, propellantKg: 240, boostThrustN: 60_000, boostTimeS: 4.5, sustainThrustN: 15_000, sustainTimeS: 12, refAreaM2: 0.10, cdMach: [[0, 0.44], [1, 0.85], [2.8, 0.6]], cnAlphaPerRad: 18, cnMax: 10, maxG: 15, navGain: 3.4, maxFlightS: 42, minSpeedMs: 210 },
    proximityM: 18, warheadDamage: 75,
  },
  'ship-kresta2': {
    // Authentic 1986 Kresta II M-11 Shtorm (SA-N-3 Goblet): 100 m minimum altitude floor, 2 channels
    id: 'sa-n-3', name: 'Kresta II M-11 Shtorm (SA-N-3)', symbol: 'K2', requiresRadarType: null,
    minRangeM: 3000, maxRangeM: 34_000, lockTimeS: 5.8, reloadS: 17, ammo: 6,
    radar: {
      kind: 'radar', band: 'radar-x', fovDeg: 360, gimbalDeg: 90, trackRateDegS: 30, memoryS: 2.0, settleS: 0.5,
      acquireSnr: 1.0, loseSnr: 0.5, noiseDeg: 0.35, refRangeM: 38_000,
      radar: { notchMs: 26, clutterElevDeg: 3.0, maxRangeM: 42_000, clutterLossDb: 11, multipathAltM: 120, multipathNoiseDeg: 2.3, minAltM: 100 },
    },
    flight: { launchMassKg: 550, propellantKg: 240, boostThrustN: 60_000, boostTimeS: 4.5, sustainThrustN: 15_000, sustainTimeS: 12, refAreaM2: 0.10, cdMach: [[0, 0.44], [1, 0.85], [2.8, 0.6]], cnAlphaPerRad: 18, cnMax: 10, maxG: 15, navGain: 3.4, maxFlightS: 42, minSpeedMs: 210 },
    proximityM: 18, warheadDamage: 75,
  },
  'ship-kashin': {
    // Forward radar picket Kashin: M-1 Volna (SA-N-1 Goa), 100 m floor, single-channel Peel Group
    id: 'sa-n-1', name: 'Kashin M-1 Volna (SA-N-1)', symbol: 'KN', requiresRadarType: null,
    minRangeM: 2800, maxRangeM: 22_000, lockTimeS: 6.2, reloadS: 19, ammo: 4,
    radar: {
      kind: 'radar', band: 'radar-x', fovDeg: 360, gimbalDeg: 90, trackRateDegS: 26, memoryS: 1.6, settleS: 0.6,
      acquireSnr: 1.0, loseSnr: 0.55, noiseDeg: 0.42, refRangeM: 28_000,
      radar: { notchMs: 30, clutterElevDeg: 3.2, maxRangeM: 30_000, clutterLossDb: 12, multipathAltM: 120, multipathNoiseDeg: 2.5, minAltM: 100 },
    },
    flight: { launchMassKg: 953, propellantKg: 420, boostThrustN: 95_000, boostTimeS: 4.0, sustainThrustN: 18_000, sustainTimeS: 12, refAreaM2: 0.14, cdMach: [[0, 0.48], [1, 0.9], [2.6, 0.65]], cnAlphaPerRad: 16, cnMax: 9, maxG: 14, navGain: 3.2, maxFlightS: 36, minSpeedMs: 200 },
    proximityM: 16, warheadDamage: 72,
  },
  'ship-krivak': {
    // Close-in Krivak I/II escort: M-4 Osa-M (SA-N-4 Gecko), 12 km range, 25 m floor, single-channel Pop Group
    id: 'sa-n-4', name: 'Krivak M-4 Osa-M (SA-N-4)', symbol: 'FK', requiresRadarType: null,
    minRangeM: 1500, maxRangeM: 12_000, lockTimeS: 4.8, reloadS: 14, ammo: 6,
    radar: {
      kind: 'radar', band: 'radar-x', fovDeg: 360, gimbalDeg: 90, trackRateDegS: 38, memoryS: 1.5, settleS: 0.5,
      acquireSnr: 1.0, loseSnr: 0.5, noiseDeg: 0.35, refRangeM: 18_000,
      radar: { notchMs: 22, clutterElevDeg: 2.5, maxRangeM: 20_000, clutterLossDb: 8, multipathAltM: 55, multipathNoiseDeg: 1.8, minAltM: 25 },
    },
    flight: { launchMassKg: 130, propellantKg: 48, boostThrustN: 22_000, boostTimeS: 2.5, sustainThrustN: 4200, sustainTimeS: 9.0, refAreaM2: 0.034, cdMach: [[0, 0.45], [1, 0.88], [2.4, 0.65]], cnAlphaPerRad: 20, cnMax: 10, maxG: 18, navGain: 3.5, maxFlightS: 24, minSpeedMs: 170 },
    proximityM: 12, warheadDamage: 55,
  },
};

/** Close-in SA-N-4 Osa-M backup spec for Kiev-class when low-flying TSR-2 presses inside 12 km (below SA-N-3 100 m floor). */
const KIEV_OSA_BACKUP: SamSystemSpec = {
  ...SAM_CATALOG['ship-krivak']!,
  name: 'Kiev M-4 Osa-M (SA-N-4)',
  symbol: 'KV',
};

export interface HostileSamMissile {
  id: string;
  shooterUid: string;
  spec: SamSystemSpec;
  st: MissileFlightState;
  prevPos: Vec3;
  guideU: Vec3 | null;
  guideOmega: Vec3;
  done: boolean;
  lostTrackS: number;
  /** Chaff decoy id this SAM is currently seduced onto (null when tracking the player). */
  decoyedChaffId?: string | null;
  /** Sim time until which this SAM stays seduced onto the chaff cloud. */
  decoyedUntilS?: number;
}

export interface SamSiteState {
  uid: string;
  spec: SamSystemSpec;
  ammoLeft: number;
  lockS: number;
  cooldownS: number;
  locking: boolean;
}

export type SamEvent =
  | { kind: 'samLaunch'; time: number; missileId: string; shooterUid: string; systemName: string; symbol: string; pos: Vec3; relBearingDeg: number }
  | { kind: 'samHit'; time: number; missileId: string; systemName: string; pos: Vec3; damage: number }
  | { kind: 'samMiss'; time: number; missileId: string; systemName: string; pos: Vec3; reason: string };

export class SamDefenseDirector {
  readonly sites = new Map<string, SamSiteState>();
  readonly missiles: HostileSamMissile[] = [];
  /** Scales lock time & reload (1.5 Cadet, 1.0 Normal, 0.8 Veteran, 0.65 Ace). */
  reactionScale = 1.0;
  /** Scales warhead lethality (0.65 Cadet .. 1.35 Ace). */
  lethalityScale = 1.0;
  /** Disabled on practice weapons range unless enabled by a campaign sortie. */
  enabled = false;
  /** True during Turn 1 Cold War exercise/shadowing overflight: Soviet fleet holds fire and does not lock/launch. */
  holdFire = false;

  private nextId = 1;
  private scanAccumS = 0;

  /** IDs of sites currently guiding an active SAM missile in flight (for RWR LAUNCH warnings). */
  activeLaunchShooters(): Set<string> {
    const s = new Set<string>();
    for (const m of this.missiles) if (!m.done) s.add(m.shooterUid);
    return s;
  }

  private hasSupportingRadar(site: GroundTarget, radarType: string | null, all: ReadonlyArray<GroundTarget>): boolean {
    if (!radarType) return true;
    for (const g of all) {
      if (g.destroyed || g.type.id !== radarType) continue;
      if (Math.hypot(g.pos.x - site.pos.x, g.pos.y - site.pos.y) < 3500) return true;
    }
    return false;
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
  ): SamEvent[] {
    const events: SamEvent[] = [];
    if (!this.enabled || this.holdFire) return events;

    // 1. Scan & launch from live Soviet SAMs / warships at 2 Hz
    this.scanAccumS += dt;
    if (this.scanAccumS >= 0.5) {
      const stepS = this.scanAccumS;
      this.scanAccumS = 0;
      for (const g of ground) {
        if (g.destroyed || g.burning || g.withdrawing || g.type.faction === 'nato') continue;
        const baseSpec = SAM_CATALOG[g.type.id];
        if (!baseSpec) continue;
        const origin: Vec3 = { x: g.pos.x, y: g.pos.y, z: g.pos.z + Math.max(4, g.type.sizeM[2]) };
        const dist = length(sub(player.pos, origin));
        // Kiev switches to close-in SA-N-4 Osa-M when a low-flying attacker presses inside 12 km below SA-N-3's 100 m floor.
        const spec = (g.type.id === 'ship-kiev' && dist <= KIEV_OSA_BACKUP.maxRangeM && player.pos.z < 100)
          ? KIEV_OSA_BACKUP
          : baseSpec;
        let st = this.sites.get(g.uid);
        if (!st) {
          st = { uid: g.uid, spec, ammoLeft: baseSpec.ammo, lockS: 0, cooldownS: 3, locking: false };
          this.sites.set(g.uid, st);
        }
        st.spec = spec;
        if (st.cooldownS > 0) st.cooldownS = Math.max(0, st.cooldownS - stepS);
        if (st.ammoLeft <= 0 || !this.hasSupportingRadar(g, spec.requiresRadarType, ground)) {
          st.lockS = 0;
          st.locking = false;
          continue;
        }
        if (dist < spec.minRangeM || dist > spec.maxRangeM) {
          st.lockS = Math.max(0, st.lockS - stepS);
          st.locking = false;
          continue;
        }
        const det = observeRadar(spec.radar, origin, { x: 0, y: 0, z: 0 }, player, env, true);
        if (det.obs.blocked === null && det.obs.snr >= spec.radar.acquireSnr) {
          st.locking = true;
          st.lockS += stepS;
          const needS = spec.lockTimeS * this.reactionScale;
          if (st.lockS >= needS && st.cooldownS <= 0 && this.missiles.length < 4) {
            // Launch SAM upward-and-toward player
            st.ammoLeft--;
            st.lockS = 0;
            st.cooldownS = spec.reloadS * this.reactionScale;
            const toP = normalize(sub(player.pos, origin));
            const launchDir = normalize({ x: toP.x, y: toP.y, z: Math.max(toP.z + 0.35, 0.45) });
            const mId = `sam-${this.nextId++}`;
            const mst = newMissileFlight(spec.flight, { x: origin.x, y: origin.y, z: origin.z + 3 }, scale(launchDir, 90));
            this.missiles.push({
              id: mId, shooterUid: g.uid, spec, st: mst, prevPos: { ...mst.pos },
              guideU: toP, guideOmega: { x: 0, y: 0, z: 0 }, done: false, lostTrackS: 0,
            });
            const body = qRotateInv(player.q, normalize(sub(origin, player.pos)));
            const relBearingDeg = Math.atan2(body.y, body.x) / DEG;
            events.push({ kind: 'samLaunch', time, missileId: mId, shooterUid: g.uid, systemName: spec.name, symbol: spec.symbol, pos: origin, relBearingDeg });
          }
        } else {
          st.locking = false;
          st.lockS = Math.max(0, st.lockS - stepS * 1.5);
        }
      }
    }

    // 2. Step in-flight hostile SAM missiles
    for (let i = this.missiles.length - 1; i >= 0; i--) {
      const m = this.missiles[i]!;
      m.prevPos = { ...m.st.pos };
      const shooter = ground.find((g) => g.uid === m.shooterUid);
      const shooterAlive = !!shooter && !shooter.destroyed && !shooter.burning && !shooter.withdrawing && this.hasSupportingRadar(shooter, m.spec.requiresRadarType, ground);
      let guided = false;
      let aimPos = player.pos;
      let jitterDeg = 0.25;

      if (shooterAlive) {
        const origin: Vec3 = { x: shooter!.pos.x, y: shooter!.pos.y, z: shooter!.pos.z + Math.max(4, shooter!.type.sizeM[2]) };
        const det = observeRadar(m.spec.radar, origin, { x: 0, y: 0, z: 0 }, player, env, true);
        if (det.obs.blocked === null && det.obs.snr >= m.spec.radar.loseSnr) {
          guided = true;
          m.lostTrackS = 0;
          jitterDeg = Math.hypot(m.spec.radar.noiseDeg, det.obs.multipathDeg ?? 0);

          // Check persistent chaff seduction (works with OR without ECM; beaming + Sky Shadow ECM strongly boost decoy chance!)
          if (m.decoyedChaffId && (m.decoyedUntilS ?? 0) > time) {
            const seduced = decoys.find((d) => d.id === m.decoyedChaffId && d.kind === 'chaff');
            if (seduced) {
              aimPos = seduced.pos;
            } else {
              m.decoyedChaffId = null;
            }
          } else {
            m.decoyedChaffId = null;
            const dToMsl = length(sub(m.st.pos, player.pos));
            if (dToMsl <= 14_000) {
              const nearChaff = decoys.find((d) => d.kind === 'chaff' && d.ageS >= 0.15 && d.ageS < 6.5 && length(sub(d.pos, player.pos)) < 750);
              if (nearChaff) {
                const toOrigin = normalize(sub(origin, player.pos));
                const pSpeed = Math.max(1, length(player.vel));
                const radialFrac = Math.abs(dot(player.vel, toOrigin)) / pSpeed; // 0 = beaming, 1 = nose-on
                const beamBonus = radialFrac < 0.35 ? 2.2 : radialFrac < 0.65 ? 1.35 : 0.75;
                const ecmBonus = (player.ecmDb ?? 0) > 0 ? 1.9 : 1.0;
                const ratePerS = 0.32 * beamBonus * ecmBonus;
                if (rng.chance(1 - Math.exp(-ratePerS * dt))) {
                  m.decoyedChaffId = nearChaff.id;
                  m.decoyedUntilS = time + 2.4;
                  aimPos = nearChaff.pos;
                }
              }
            }
          }
        } else {
          m.lostTrackS += dt;
        }
      } else {
        m.lostTrackS += dt;
      }

      let cmd: Vec3;
      if (guided && m.st.t > 0.4) {
        const to = sub(aimPos, m.st.pos);
        const R = Math.max(length(to), 1);
        const jitterRad = jitterDeg * DEG * 1.5;
        const noisy = normalize(add(scale(to, 1 / R), { x: (rng.next() - 0.5) * jitterRad, y: (rng.next() - 0.5) * jitterRad, z: (rng.next() - 0.5) * jitterRad }));
        if (m.guideU) {
          const raw = scale(cross(m.guideU, noisy), 1 / Math.max(dt, 1e-6));
          const a = Math.min(1, dt / 0.1);
          m.guideOmega = add(scale(m.guideOmega, 1 - a), scale(raw, a));
        }
        m.guideU = noisy;
        cmd = pnCommand(m.spec.flight.navGain, noisy, m.guideOmega, Math.max(m.st.speedMs, 260), m.st.vel);
      } else {
        cmd = pnCommand(0, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, 0, m.st.vel);
      }

      stepMissileFlight(m.spec.flight, m.st, cmd, { x: 0, y: 0, z: 0 }, dt);

      // Swept-segment closest-approach proximity fuze (prevents Mach 4 SA-10 / SA-N-6 tunneling at 1,700 m/s closure!)
      const playerPrev = sub(player.pos, scale(player.vel, dt));
      const dPlayerSwept = closestApproach(sub(m.prevPos, playerPrev), sub(m.st.vel, player.vel), dt).distanceM;
      const dPlayer = length(sub(m.st.pos, player.pos));
      if (m.st.t > 1.0 && dPlayerSwept <= m.spec.proximityM) {
        m.done = true;
        events.push({ kind: 'samHit', time, missileId: m.id, systemName: m.spec.name, pos: { ...m.st.pos }, damage: Math.round(m.spec.warheadDamage * this.lethalityScale) });
        this.missiles.splice(i, 1);
        continue;
      }
      const gnd = Math.max(groundAt(m.st.pos.x, m.st.pos.y), 0);
      if (m.st.pos.z <= gnd) {
        m.done = true;
        events.push({ kind: 'samMiss', time, missileId: m.id, systemName: m.spec.name, pos: { ...m.st.pos }, reason: 'impacted terrain/sea (multipath)' });
        this.missiles.splice(i, 1);
        continue;
      }
      if (m.lostTrackS > 3.5 || m.st.t > m.spec.flight.maxFlightS || (!m.st.motorOn && m.st.speedMs < m.spec.flight.minSpeedMs)) {
        m.done = true;
        events.push({ kind: 'samMiss', time, missileId: m.id, systemName: m.spec.name, pos: { ...m.st.pos }, reason: !shooterAlive ? 'radar destroyed' : m.lostTrackS > 3.5 ? 'lost lock' : 'ran out of energy' });
        this.missiles.splice(i, 1);
        continue;
      }
      // Flying away past player -> miss
      if (m.st.t > 3 && dPlayer > 350 && dot(sub(m.st.pos, player.pos), sub(m.st.vel, player.vel)) > 0) {
        m.done = true;
        events.push({ kind: 'samMiss', time, missileId: m.id, systemName: m.spec.name, pos: { ...m.st.pos }, reason: 'evaded' });
        this.missiles.splice(i, 1);
      }
    }

    return events;
  }
}
