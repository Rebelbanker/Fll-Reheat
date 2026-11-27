import { length, scale, sub, type Vec3 } from '../vec';
import { K_OPTICAL, lineOfSight, type LosTerrain } from '../sensors/lineOfSight';
import type { GroundTarget } from './groundTargets';
import { closestApproach } from './missileFlight';

// Historically accurate 1986 Soviet Northern Fleet naval anti-aircraft artillery (AAA) & CIWS simulation.
// Every ship class in content/ground/targets.json carries its real 1986 deck gun & CIWS battery
// (caliber, mount count, muzzle velocity, effective AA range, radar vs optical fire control, burst doctrine).
// Pure simulation module — zero Three.js or DOM imports.

export type NavalGunKind = 'dp-flak' | 'autocannon' | 'ciws';

export interface NavalGunMountSpec {
  /** Official Soviet weapon designation (e.g. 'AK-630', 'AK-130', 'AK-100', 'AK-726', 'AK-725', 'SM-5-1', 'V-11', 'ZIF-31B', '2M-3M'). */
  weapon: string;
  caliberMm: number;
  kind: NavalGunKind;
  /** Number of mounts fitted on this ship class in 1986. */
  mounts: number;
  /** Muzzle velocity (m/s). */
  muzzleVelMs: number;
  /** Effective anti-aircraft slant range (m). */
  maxRangeM: number;
  /** Minimum slant range (m). */
  minRangeM: number;
  /** Maximum anti-aircraft engagement altitude (m). */
  maxAltM: number;
  /** Radar fire-control guided (tighter lead, faster acquisition) vs optical director. */
  radarGuided: boolean;
  /** Time between visual tracer salvos / flak rounds per active mount (s). */
  salvoIntervalS: number;
  /** Burst length (s) before mandatory cooling / re-lay pause. */
  burstDurationS: number;
  /** Cooling / tracking pause between bursts (s). */
  cooldownS: number;
  /** Angular dispersion (radians, 1-sigma) on ballistic lead solution. */
  spreadRad: number;
  /** Proximity-fuze burst radius (m) for DP flak shells (0 for direct-impact autocannon/CIWS). */
  flakRadiusM: number;
  /** Can engage incoming bombs / anti-ship missiles inside CIWS range. */
  antiOrdnance: boolean;
  /** Damage points per direct hit / close proximity burst. */
  damagePoints: number;
}

export interface ShipGunProfile {
  shipClass: string;
  /** Short historical fire-control summary (used in briefing / tests / telemetry). */
  summary: string;
  batteries: ReadonlyArray<NavalGunMountSpec>;
}

const AK_130: Omit<NavalGunMountSpec, 'mounts'> = {
  weapon: 'AK-130',
  caliberMm: 130,
  kind: 'dp-flak',
  muzzleVelMs: 850,
  maxRangeM: 12_000,
  minRangeM: 700,
  maxAltM: 9_000,
  radarGuided: true, // MR-184 Lev-218 Kite Screech
  salvoIntervalS: 1.05,
  burstDurationS: 5.5,
  cooldownS: 3.5,
  spreadRad: 0.016,
  flakRadiusM: 20,
  antiOrdnance: false,
  damagePoints: 34,
};

const AK_100: Omit<NavalGunMountSpec, 'mounts'> = {
  weapon: 'AK-100',
  caliberMm: 100,
  kind: 'dp-flak',
  muzzleVelMs: 880,
  maxRangeM: 10_000,
  minRangeM: 600,
  maxAltM: 8_000,
  radarGuided: true, // MR-145 Lev-114 Kite Screech
  salvoIntervalS: 1.15,
  burstDurationS: 5.0,
  cooldownS: 3.2,
  spreadRad: 0.017,
  flakRadiusM: 16,
  antiOrdnance: false,
  damagePoints: 26,
};

const SM_5_1: Omit<NavalGunMountSpec, 'mounts'> = {
  weapon: 'SM-5-1',
  caliberMm: 100,
  kind: 'dp-flak',
  muzzleVelMs: 900,
  maxRangeM: 10_000,
  minRangeM: 800,
  maxAltM: 8_500,
  radarGuided: true, // SPN-500 / Yakor-M2 Egg Cup
  salvoIntervalS: 1.8,
  burstDurationS: 6.0,
  cooldownS: 4.0,
  spreadRad: 0.028, // 1950s electromechanical director
  flakRadiusM: 15,
  antiOrdnance: false,
  damagePoints: 25,
};

const AK_726: Omit<NavalGunMountSpec, 'mounts'> = {
  weapon: 'AK-726',
  caliberMm: 76.2,
  kind: 'dp-flak',
  muzzleVelMs: 980,
  maxRangeM: 10_000,
  minRangeM: 500,
  maxAltM: 7_500,
  radarGuided: true, // MR-105 Turel Owl Screech
  salvoIntervalS: 0.72,
  burstDurationS: 4.5,
  cooldownS: 3.8,
  spreadRad: 0.019,
  flakRadiusM: 12,
  antiOrdnance: false,
  damagePoints: 18,
};

const AK_725: Omit<NavalGunMountSpec, 'mounts'> = {
  weapon: 'AK-725',
  caliberMm: 57,
  kind: 'dp-flak',
  muzzleVelMs: 1020,
  maxRangeM: 6_500,
  minRangeM: 350,
  maxAltM: 5_500,
  radarGuided: true, // MR-103 Bars Muff Cob
  salvoIntervalS: 0.42,
  burstDurationS: 4.0,
  cooldownS: 3.2,
  spreadRad: 0.021,
  flakRadiusM: 8,
  antiOrdnance: false,
  damagePoints: 14,
};

const ZIF_31B: Omit<NavalGunMountSpec, 'mounts'> = {
  weapon: 'ZIF-31B',
  caliberMm: 57,
  kind: 'autocannon',
  muzzleVelMs: 1000,
  maxRangeM: 5_500,
  minRangeM: 300,
  maxAltM: 4_500,
  radarGuided: false, // optical only on Project 1171 Alligator
  salvoIntervalS: 0.55,
  burstDurationS: 3.8,
  cooldownS: 3.5,
  spreadRad: 0.032,
  flakRadiusM: 6,
  antiOrdnance: false,
  damagePoints: 13,
};

const V_11: Omit<NavalGunMountSpec, 'mounts'> = {
  weapon: 'V-11',
  caliberMm: 37,
  kind: 'autocannon',
  muzzleVelMs: 880,
  maxRangeM: 4_000,
  minRangeM: 200,
  maxAltM: 3_500,
  radarGuided: false, // optical twin 37mm mounts on Sverdlov-class Murmansk
  salvoIntervalS: 0.22,
  burstDurationS: 3.2,
  cooldownS: 2.8,
  spreadRad: 0.034,
  flakRadiusM: 0,
  antiOrdnance: false,
  damagePoints: 9,
};

const M_2M3M: Omit<NavalGunMountSpec, 'mounts'> = {
  weapon: '2M-3M',
  caliberMm: 25,
  kind: 'autocannon',
  muzzleVelMs: 890,
  maxRangeM: 2_500,
  minRangeM: 150,
  maxAltM: 2_200,
  radarGuided: false,
  salvoIntervalS: 0.2,
  burstDurationS: 2.8,
  cooldownS: 3.0,
  spreadRad: 0.036,
  flakRadiusM: 0,
  antiOrdnance: false,
  damagePoints: 7,
};

const AK_630: Omit<NavalGunMountSpec, 'mounts'> = {
  weapon: 'AK-630',
  caliberMm: 30,
  kind: 'ciws',
  muzzleVelMs: 890,
  maxRangeM: 4_000,
  minRangeM: 180,
  maxAltM: 3_500,
  radarGuided: true, // MR-123 Vympel Bass Tilt
  salvoIntervalS: 0.09,
  burstDurationS: 2.2,
  cooldownS: 2.6,
  spreadRad: 0.015,
  flakRadiusM: 0,
  antiOrdnance: true,
  damagePoints: 8,
};

/** Soviet ZSU-23-4 Shilka quad 23mm AZP-23 radar-guided SPAAG (1RL33 Gun Dish). */
const AZP_23_SHILKA: Omit<NavalGunMountSpec, 'mounts'> = {
  weapon: 'AZP-23 Shilka',
  caliberMm: 23,
  kind: 'autocannon',
  muzzleVelMs: 970,
  maxRangeM: 2_600,
  minRangeM: 120,
  maxAltM: 2_000,
  radarGuided: true, // 1RL33 Gun Dish
  salvoIntervalS: 0.085,
  burstDurationS: 2.0,
  cooldownS: 2.4,
  spreadRad: 0.017,
  flakRadiusM: 0,
  antiOrdnance: false,
  damagePoints: 6,
};

/** Land-based Soviet AAA / SPAAG gun profiles stepped alongside warship batteries. */
export const GROUND_AAA_PROFILES: Readonly<Record<string, ShipGunProfile>> = {
  'zsu-23-4': {
    shipClass: 'ZSU-23-4 Shilka SPAAG',
    summary: '4x 23mm AZP-23 autocannon (1RL33 Gun Dish radar)',
    batteries: [{ ...AZP_23_SHILKA, mounts: 1 }],
  },
};

/** Researched 1986 Northern Fleet naval gun & CIWS suites for all 14 ship classes in content/ground/targets.json. */
export const NAVAL_GUN_PROFILES: Readonly<Record<string, ShipGunProfile>> = {
  'ship-kirov': {
    shipClass: 'Kirov-class (Proj. 1144)',
    summary: '2x1 100mm AK-100 + 8x6 30mm AK-630 CIWS (MR-145 / Bass Tilt)',
    batteries: [
      { ...AK_100, mounts: 2 },
      { ...AK_630, mounts: 8 },
    ],
  },
  'ship-kiev': {
    shipClass: 'Kiev-class (Proj. 1143)',
    summary: '2x2 76.2mm AK-726 + 8x6 30mm AK-630 CIWS (Owl Screech / Bass Tilt)',
    batteries: [
      { ...AK_726, mounts: 2 },
      { ...AK_630, mounts: 8 },
    ],
  },
  'ship-slava': {
    shipClass: 'Slava-class (Proj. 1164)',
    summary: '1x2 130mm AK-130 + 6x6 30mm AK-630 CIWS (Kite Screech / Bass Tilt)',
    batteries: [
      { ...AK_130, mounts: 1 },
      { ...AK_630, mounts: 6 },
    ],
  },
  'ship-kresta2': {
    shipClass: 'Kresta II-class (Proj. 1134A)',
    summary: '2x2 57mm AK-725 + 4x6 30mm AK-630 CIWS (Muff Cob / Bass Tilt)',
    batteries: [
      { ...AK_725, mounts: 2 },
      { ...AK_630, mounts: 4 },
    ],
  },
  'ship-sverdlov': {
    shipClass: 'Sverdlov-class (Proj. 68bis Murmansk)',
    summary: '6x2 100mm SM-5-1 DP + 16x2 37mm V-11 optical AA (no CIWS)',
    batteries: [
      { ...SM_5_1, mounts: 6 },
      { ...V_11, mounts: 16 },
    ],
  },
  'ship-sovremenny': {
    shipClass: 'Sovremenny-class (Proj. 956)',
    summary: '2x2 130mm AK-130 + 4x6 30mm AK-630 CIWS (MR-184 / Bass Tilt)',
    batteries: [
      { ...AK_130, mounts: 2 },
      { ...AK_630, mounts: 4 },
    ],
  },
  'ship-udaloy': {
    shipClass: 'Udaloy-class (Proj. 1155)',
    summary: '2x1 100mm AK-100 + 4x6 30mm AK-630 CIWS (Kite Screech / Bass Tilt)',
    batteries: [
      { ...AK_100, mounts: 2 },
      { ...AK_630, mounts: 4 },
    ],
  },
  'ship-kashin': {
    shipClass: 'Kashin-class (Proj. 61M)',
    summary: '2x2 76.2mm AK-726 + 4x6 30mm AK-630 CIWS (Owl Screech / Bass Tilt)',
    batteries: [
      { ...AK_726, mounts: 2 },
      { ...AK_630, mounts: 4 },
    ],
  },
  'ship-krivak': {
    shipClass: 'Krivak I/II-class (Proj. 1135)',
    summary: '2x2 76.2mm AK-726 aft superfiring DP (no AK-630 CIWS)',
    batteries: [
      { ...AK_726, mounts: 2 },
    ],
  },
  'ship-alligator': {
    shipClass: 'Alligator-class LST (Proj. 1171)',
    summary: '1x2 57mm ZIF-31B + 2x2 25mm 2M-3M optical AA',
    batteries: [
      { ...ZIF_31B, mounts: 1 },
      { ...M_2M3M, mounts: 2 },
    ],
  },
  'ship-ropucha': {
    shipClass: 'Ropucha-class LST (Proj. 775)',
    summary: '2x2 57mm AK-725 DP (MR-103 Bars Muff Cob radar)',
    batteries: [
      { ...AK_725, mounts: 2 },
    ],
  },
  'ship-aist': {
    shipClass: 'Aist-class Assault Hovercraft (Proj. 1232.1)',
    summary: '2x2 30mm AK-230 radar/optical autocannons (MR-104 Drum Tilt)',
    batteries: [
      { ...AK_630, weapon: 'AK-230', kind: 'autocannon', antiOrdnance: false, salvoIntervalS: 0.14, mounts: 2 },
    ],
  },
  'ship-ondatra': {
    shipClass: 'Ondatra-class Beach Landing Craft (Proj. 1176)',
    summary: 'Unarmed beaching LCM (small arms / MANPADS only)',
    batteries: [],
  },
  'ship-balzam': {
    shipClass: 'Balzam-class SIGINT AGI (Proj. 1826)',
    summary: '1x6 30mm AK-630 CIWS self-defense mount',
    batteries: [
      { ...AK_630, mounts: 1 },
    ],
  },
  'ship-chilikin': {
    shipClass: 'Boris Chilikin-class Oiler (Proj. 1559V)',
    summary: 'Unarmed fleet replenishment oiler (1986 configuration)',
    batteries: [],
  },
  'ship-roro': {
    shipClass: 'Mobilized MMP Arctic Ro-Ro Transport',
    summary: 'Unarmed merchant transport vessel',
    batteries: [],
  },
};

export interface NavalProjectile {
  id: number;
  shipUid: string;
  weapon: string;
  kind: NavalGunKind;
  caliberMm: number;
  pos: Vec3;
  vel: Vec3;
  ageS: number;
  maxLifeS: number;
  /** Proximity burst distance for DP flak (0 for direct-impact autocannon/CIWS). */
  flakRadiusM: number;
  damagePoints: number;
  /** Target ordnance ID if fired by CIWS against an incoming bomb/missile. */
  targetOrdnanceId?: string;
}

export interface FlakBurstEvent {
  id: number;
  pos: Vec3;
  caliberMm: number;
  weapon: string;
  shipUid: string;
  ageS: number;
  maxAgeS: number;
}

export interface NavalFireOutcome {
  playerHits: Array<{ weapon: string; shipUid: string; caliberMm: number; damagePoints: number; pos: Vec3 }>;
  interceptedOrdnanceIds: string[];
  newShots: number;
  newBursts: number;
}

interface BatteryRuntime {
  burstLeftS: number;
  cooldownLeftS: number;
  shotTimerS: number;
}

export interface NavalThreatTarget {
  pos: Vec3;
  vel: Vec3;
  /** Normal load factor (G) — hard maneuvering increases AAA ballistic lead error. */
  nz: number;
  alive: boolean;
}

export interface IncomingOrdnance {
  id: string;
  pos: Vec3;
  vel: Vec3;
  /**
   * When true, AK-630 CIWS fires live visual tracers at this ordnance without rolling a duplicate
   * kill check (used for anti-ship missiles whose terminal CIWS/chaff defense is authoritatively
   * resolved in Engagement.stepMissile with channel saturation, sea clutter & ECM).
   */
  visualCiwsOnly?: boolean;
}

const MAX_PROJECTILES = 220;
const MAX_BURSTS = 48;

export class NavalGunSystem {
  readonly projectiles: NavalProjectile[] = [];
  readonly bursts: FlakBurstEvent[] = [];
  private readonly runtime = new Map<string, BatteryRuntime>();
  private nextId = 1;
  private rngState = 0x51a7_9f23;

  private rand(): number {
    // Fast deterministic xorshift32
    let x = this.rngState | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x;
    return ((x >>> 0) / 0x1_0000_0000);
  }

  private randSigned(): number {
    return (this.rand() + this.rand() - 1); // triangular [-1, 1]
  }

  reset(): void {
    this.projectiles.length = 0;
    this.bursts.length = 0;
    this.runtime.clear();
  }

  /**
   * Step all Soviet warship AAA & CIWS batteries against the player aircraft and any incoming ordnance.
   * Holds fire cleanly when `hostilitiesOpen === false` (e.g., Turn 1 peacetime overflight).
   */
  step(
    dt: number,
    ships: ReadonlyArray<GroundTarget>,
    player: NavalThreatTarget,
    ordnance: ReadonlyArray<IncomingOrdnance>,
    hostilitiesOpen: boolean,
    los?: LosTerrain | null,
    groundAt?: (x: number, y: number) => number,
  ): NavalFireOutcome {
    const outcome: NavalFireOutcome = {
      playerHits: [],
      interceptedOrdnanceIds: [],
      newShots: 0,
      newBursts: 0,
    };

    // 1. Advance existing flak clouds
    for (let i = this.bursts.length - 1; i >= 0; i--) {
      const b = this.bursts[i]!;
      b.ageS += dt;
      if (b.ageS >= b.maxAgeS) this.bursts.splice(i, 1);
    }

    // 2. Advance ballistic projectiles & check swept-segment closest-approach proximity/direct hits (zero tunneling!)
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i]!;
      const prevPos: Vec3 = { ...p.pos };
      const stepVel: Vec3 = { ...p.vel };
      p.ageS += dt;
      p.pos.x += p.vel.x * dt;
      p.pos.y += p.vel.y * dt;
      p.pos.z += p.vel.z * dt;
      p.vel.z -= 9.81 * dt;

      const surfaceZ = groundAt ? Math.max(0, groundAt(p.pos.x, p.pos.y)) : (los ? Math.max(0, los.heightAt(p.pos.x, p.pos.y)) : 0);
      let remove = p.ageS >= p.maxLifeS || p.pos.z <= surfaceZ;

      // CIWS anti-ordnance interception check (swept direct-impact 30mm shell vs free-fall ordnance: 2.0 m physical radius;
      // anti-ship missiles with visualCiwsOnly=true are resolved authoritatively in Engagement.stepMissile).
      if (!remove && p.targetOrdnanceId) {
        const ord = ordnance.find((o) => o.id === p.targetOrdnanceId);
        if (ord && !ord.visualCiwsOnly) {
          const ordPrev = sub(ord.pos, scale(ord.vel, dt));
          const missM = closestApproach(sub(prevPos, ordPrev), sub(stepVel, ord.vel), dt).distanceM;
          if (missM <= 2.0) {
            outcome.interceptedOrdnanceIds.push(ord.id);
            this.pushBurst(p.pos, p.caliberMm, p.weapon, p.shipUid, 0.9);
            outcome.newBursts++;
            remove = true;
          }
        }
      }

      // Check player hit or proximity flak burst using swept closest-approach (accurate physical hitboxes, zero tunneling!)
      if (!remove && player.alive) {
        const playerPrev = sub(player.pos, scale(player.vel, dt));
        const dist = closestApproach(sub(prevPos, playerPrev), sub(stepVel, player.vel), dt).distanceM;
        if (p.flakRadiusM > 0) {
          // Proximity-fuzed DP shell bursts near aircraft OR at end of fuze flight time
          const fuzeTrigger = dist <= p.flakRadiusM * 1.15 || p.ageS >= p.maxLifeS - dt * 1.5;
          if (fuzeTrigger && p.ageS > 0.35) {
            this.pushBurst(p.pos, p.caliberMm, p.weapon, p.shipUid, p.caliberMm >= 100 ? 4.2 : 3.0);
            outcome.newBursts++;
            if (dist <= p.flakRadiusM) {
              const falloff = Math.max(0.18, 1 - dist / p.flakRadiusM);
              outcome.playerHits.push({
                weapon: p.weapon,
                shipUid: p.shipUid,
                caliberMm: p.caliberMm,
                damagePoints: p.damagePoints * falloff,
                pos: { ...p.pos },
              });
            }
            remove = true;
          }
        } else if (dist <= 5.5) {
          // Direct-impact 25/30/37mm autocannon / CIWS round against aircraft (~11.3-11.7 m wingspan -> 5.5 m half-span)
          outcome.playerHits.push({
            weapon: p.weapon,
            shipUid: p.shipUid,
            caliberMm: p.caliberMm,
            damagePoints: p.damagePoints,
            pos: { ...p.pos },
          });
          remove = true;
        }
      }

      if (remove) this.projectiles.splice(i, 1);
    }

    if (!hostilitiesOpen) return outcome;

    // 3. Fire live Soviet warship gun & CIWS batteries + land-based ZSU-23-4 Shilka SPAAGs within historical envelopes
    for (const ship of ships) {
      if (ship.destroyed || ship.type.faction === 'nato') continue;
      const isShip = ship.type.kind === 'ship';
      const profile = isShip ? NAVAL_GUN_PROFILES[ship.type.id] : GROUND_AAA_PROFILES[ship.type.id];
      if (!profile || profile.batteries.length === 0) continue;

      const shipLen = ship.type.sizeM[0] ?? 150;
      const shipBeam = ship.type.sizeM[1] ?? 18;
      const shipDeckH = isShip ? Math.max(8, (ship.type.sizeM[2] ?? 22) * 0.48) : Math.max(2.6, ship.type.sizeM[2] ?? 2.6);
      const burningPenalty = ship.burning || ship.withdrawing;
      const fwdX = Math.sin(ship.headingRad);
      const fwdY = Math.cos(ship.headingRad);
      const rightX = fwdY;
      const rightY = -fwdX;

      for (let bi = 0; bi < profile.batteries.length; bi++) {
        const bat = profile.batteries[bi]!;
        // Burning/withdrawing ships lose heavy radar-directed DP flak; only sporadic close-in self-defense guns fire
        if (burningPenalty && bat.kind === 'dp-flak') continue;
        const key = `${ship.uid}:${bi}`;
        let rt = this.runtime.get(key);
        if (!rt) {
          rt = { burstLeftS: bat.burstDurationS * (0.4 + this.rand() * 0.6), cooldownLeftS: this.rand() * 1.2, shotTimerS: 0 };
          this.runtime.set(key, rt);
        }

        // Pick target: CIWS prioritizes incoming ordnance within 2.2 km heading toward this ship, else player aircraft
        let aimPos: Vec3 | null = null;
        let aimVel: Vec3 | null = null;
        let aimNz = 1;
        let targetOrdId: string | undefined;

        if (bat.antiOrdnance && ordnance.length > 0) {
          // Real MR-123 Bass Tilt + AK-630 effective engagement window against sea-skimming ordnance: ~2.2 km down to 180 m
          let bestDist = Math.min(bat.maxRangeM, 2_200);
          for (const o of ordnance) {
            const rel = sub(o.pos, ship.pos);
            const d = length(rel);
            if (d >= bat.minRangeM && d <= bestDist && o.pos.z > 2 && o.pos.z <= bat.maxAltM) {
              // Closing check (ordnance approaching this ship)
              const closing = -(rel.x * o.vel.x + rel.y * o.vel.y + rel.z * o.vel.z) / Math.max(d, 1);
              if (closing > 40) {
                bestDist = d;
                aimPos = o.pos;
                aimVel = o.vel;
                aimNz = 1;
                targetOrdId = o.id;
              }
            }
          }
        }

        if (!aimPos && player.alive) {
          const d = length(sub(player.pos, ship.pos));
          if (d >= bat.minRangeM && d <= bat.maxRangeM && player.pos.z >= 10 && player.pos.z <= bat.maxAltM) {
            aimPos = player.pos;
            aimVel = player.vel;
            aimNz = player.nz;
          }
        }

        if (!aimPos || !aimVel) {
          rt.cooldownLeftS = Math.max(0, rt.cooldownLeftS - dt);
          continue;
        }

        // Terrain line-of-sight check: warships in fjords and ZSU-23-4 Shilkas CANNOT shoot through Icelandic mountains!
        const checkOrigin: Vec3 = { x: ship.pos.x, y: ship.pos.y, z: ship.pos.z + shipDeckH };
        if (los && !lineOfSight(los, checkOrigin, aimPos, { k: K_OPTICAL, stepM: 350 }).clear) {
          rt.cooldownLeftS = Math.max(0, rt.cooldownLeftS - dt);
          continue;
        }

        if (rt.cooldownLeftS > 0) {
          rt.cooldownLeftS -= dt;
          continue;
        }

        rt.burstLeftS -= dt;
        rt.shotTimerS -= dt;
        if (rt.burstLeftS <= 0) {
          rt.cooldownLeftS = bat.cooldownS * (burningPenalty ? 2.4 : 1.0) * (0.75 + this.rand() * 0.5);
          rt.burstLeftS = bat.burstDurationS * (0.7 + this.rand() * 0.6);
          continue;
        }

        if (rt.shotTimerS > 0) continue;

        // Effective active mounts on the engaged beam (roughly half of port/starboard flank mounts can bear at once)
        const activeMounts = Math.max(1, Math.min(3, Math.ceil(bat.mounts * 0.5)));
        rt.shotTimerS = (bat.salvoIntervalS / Math.sqrt(activeMounts)) * (burningPenalty ? 1.8 : 1.0);

        if (this.projectiles.length >= MAX_PROJECTILES) continue;

        // Place muzzle on a realistic superstructure/deck station (or turret roof for ZSU-23-4)
        const mountIdx = Math.floor(this.rand() * bat.mounts);
        const along = !isShip ? 0 : bat.kind === 'ciws'
          ? (mountIdx % 2 === 0 ? 0.12 : -0.18) * shipLen
          : (mountIdx % 2 === 0 ? 0.3 : -0.28) * shipLen;
        const side = !isShip ? 0 : (mountIdx % 2 === 0 ? 1 : -1) * (bat.kind === 'ciws' ? shipBeam * 0.42 : 0);
        const origin: Vec3 = {
          x: ship.pos.x + fwdX * along + rightX * side,
          y: ship.pos.y + fwdY * along + rightY * side,
          z: ship.pos.z + shipDeckH,
        };

        const rel = sub(aimPos, origin);
        const dist = length(rel);
        const tof = dist / bat.muzzleVelMs;
        // Ballistic lead with gravity compensation + realistic maneuvering error (jinking defeats AAA!)
        const maneuverPenalty = 1 + Math.max(0, Math.abs(aimNz - 1) - 0.6) * 0.65;
        const spread = bat.spreadRad * maneuverPenalty;
        const leadPos: Vec3 = {
          x: aimPos.x + aimVel.x * tof,
          y: aimPos.y + aimVel.y * tof,
          z: aimPos.z + aimVel.z * tof + 0.5 * 9.81 * tof * tof,
        };
        const dirVec = sub(leadPos, origin);
        const dirLen = Math.max(1, length(dirVec));
        const ux = dirVec.x / dirLen + this.randSigned() * spread;
        const uy = dirVec.y / dirLen + this.randSigned() * spread;
        const uz = dirVec.z / dirLen + this.randSigned() * spread;
        const norm = Math.max(1e-4, Math.hypot(ux, uy, uz));

        const maxLife = bat.flakRadiusM > 0
          ? Math.min(tof * (0.94 + this.rand() * 0.14), (bat.maxRangeM * 1.15) / bat.muzzleVelMs)
          : Math.min(5.2, (bat.maxRangeM * 1.25) / bat.muzzleVelMs);

        this.projectiles.push({
          id: this.nextId++,
          shipUid: ship.uid,
          weapon: bat.weapon,
          kind: bat.kind,
          caliberMm: bat.caliberMm,
          pos: origin,
          vel: {
            x: (ux / norm) * bat.muzzleVelMs,
            y: (uy / norm) * bat.muzzleVelMs,
            z: (uz / norm) * bat.muzzleVelMs,
          },
          ageS: 0,
          maxLifeS: Math.max(0.4, maxLife),
          flakRadiusM: bat.flakRadiusM,
          damagePoints: bat.damagePoints,
          targetOrdnanceId: targetOrdId,
        });
        outcome.newShots++;
      }
    }

    return outcome;
  }

  private pushBurst(pos: Vec3, caliberMm: number, weapon: string, shipUid: string, maxAgeS: number): void {
    if (this.bursts.length >= MAX_BURSTS) this.bursts.shift();
    this.bursts.push({
      id: this.nextId++,
      pos: { ...pos },
      caliberMm,
      weapon,
      shipUid,
      ageS: 0,
      maxAgeS,
    });
  }
}
