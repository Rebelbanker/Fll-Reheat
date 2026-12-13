import { Rng } from '../battle/rng';
import type { Vec3 } from '../vec';
import { canDeployTuchaSmoke, isTargetObscuredBySmoke, type GroundTarget } from './groundTargets';

// Pure-TypeScript Living Ground War & Battlefield Atmosphere Simulation (zero DOM / three.js).
//
// Drives five stage-accurate, distance-culled battlefield behaviours during live sorties:
//  1. Live Convoy & Naval Movement: Soviet armoured columns roll realistically west along dry Route 1
//     (halting in combat formation within 3.2 km of opposing NATO garrisons/Marine companies), rear-area
//     Soviet logistics convoys shuttle between airhead/beachhead and front, underway ships steam across open sea,
//     and Aist/Ondatra landing craft shuttle physically between anchored 37th LSD ships and Hornafjörður beach.
//  2. Physical Unit-vs-Unit Ground Combat: Direct-fire tank/IFV/ATGM/VADS exchanges and 2S3/BM-21/M109 artillery
//     salvos deal real persistent damage/kills, deploy 81mm Tucha smoke screens, and emit aimed tracers & muzzle flashes.
//  3. Ambient Battlefield Tracers & Shore Bombardment: Stage-gated gunfire arcs, Murmansk 152mm shore bombardment,
//     and Keflavík QRA scramble flares.
//  4. AI CAS Salvo Visualization: Glowing rocket/cannon tracer streaks triggered by live Su-25/Mi-24V/Tornado GR.1 runs.
//  5. Persistent Smoke Plumes & Battlefield Fires: Stage-accurate smoke/fire sites culled by distance.

export interface RouteWaypoint {
  name: string;
  x: number;
  y: number;
}

export interface GroundCombatEvent {
  kind: 'groundBattleKill';
  timeS: number;
  killerUid: string;
  killerName: string;
  killerFaction: 'soviet' | 'nato';
  victimUid: string;
  victimName: string;
  victimFaction: 'soviet' | 'nato';
  pos: Vec3;
}

export type BattleZoneKind =
  | 'airhead-seizure'
  | 'beachhead'
  | 'frontline-unopposed'
  | 'frontline-battle'
  | 'shore-bombardment'
  | 'burning-city'
  | 'cratered-airhead'
  | 'evac-burn-pit'
  | 'nato-defense-line'
  | 'qra-alert'
  | 'aftermath';

export interface BattleZone {
  id: string;
  kind: BattleZoneKind;
  x: number;
  y: number;
  /** Radius over which ambient fires/tracers spread (m). */
  radiusM: number;
  /** Smoke plume intensity 0..1. */
  smokeIntensity: number;
  /** Fire/glow intensity at ground level 0..1. */
  fireIntensity: number;
  /** Vertical smoke column reach (m) — tall for burning cities/fuel depots, lower for skirmishes. */
  plumeHeightM: number;
  /** Max visual render distance (m) for this zone's smoke/glow plumes. */
  visibleRangeM: number;
  /** Ambient tracer firing rate (bursts per second, 0 for pure smoke/calm zones). */
  tracerRateHz: number;
  /** True when NATO ground troops are firing back (T+48h Marine relief arrived). */
  twoSided: boolean;
  /** Primary Soviet fire direction (compass radians, 0 = north, π/2 = east, -π/2 = west). */
  fireBearingRad: number;
  /** Ambient artillery / naval shell impact burst rate (impacts per second). */
  artilleryRateHz: number;
  /** Occasional green/red signal flare rate (flares per second). */
  flareRateHz: number;
  /** Optional unit UID that must remain alive for this zone's artillery/bombardment to keep firing (e.g. Murmansk). */
  requireUnitUid?: string;
}

export interface AmbientTracer {
  id: number;
  pos: Vec3;
  vel: Vec3;
  ageS: number;
  maxAgeS: number;
  faction: 'soviet' | 'nato' | 'flare-green' | 'flare-red';
}

export interface AmbientBurst {
  id: number;
  pos: Vec3;
  ageS: number;
  maxAgeS: number;
  scale: number;
  kind: 'artillery' | 'naval-shell' | 'muzzle-flash' | 'secondary';
}

export interface GroundWarConfig {
  zones: BattleZone[];
  routes: {
    north: ReadonlyArray<RouteWaypoint>;
    south: ReadonlyArray<RouteWaypoint>;
  };
  /** True once hostilities are open; when false, battlefield tracers/artillery/ground combat stay silent. */
  hostilitiesOpen: boolean;
  /** Seed for deterministic ambient activity & combat rolls. */
  seed?: number;
  /** Max distance from observerPos at which physical unit-vs-unit ground combat resolves (default 55 km). */
  combatRangeM?: number;
}

interface GroundCombatProfile {
  rangeM: number;
  minRangeM?: number;
  cooldownS: number;
  dmgVsArmour: number;
  dmgVsSoft: number;
  burstRounds: number;
  indirect?: boolean;
}

const GROUND_COMBAT_PROFILES: Readonly<Record<string, GroundCombatProfile>> = {
  't-80bv': { rangeM: 3_600, cooldownS: 6.5, dmgVsArmour: 0.30, dmgVsSoft: 0.55, burstRounds: 1 },
  't-72b': { rangeM: 3_600, cooldownS: 6.8, dmgVsArmour: 0.28, dmgVsSoft: 0.52, burstRounds: 1 },
  'bmd-2': { rangeM: 2_800, cooldownS: 4.8, dmgVsArmour: 0.16, dmgVsSoft: 0.38, burstRounds: 3 },
  'bmp-2': { rangeM: 2_800, cooldownS: 4.8, dmgVsArmour: 0.16, dmgVsSoft: 0.38, burstRounds: 3 },
  'pt-76': { rangeM: 2_600, cooldownS: 5.5, dmgVsArmour: 0.16, dmgVsSoft: 0.36, burstRounds: 2 },
  'btr-80': { rangeM: 2_500, cooldownS: 4.6, dmgVsArmour: 0.10, dmgVsSoft: 0.34, burstRounds: 3 },
  scorpion: { rangeM: 3_200, cooldownS: 5.8, dmgVsArmour: 0.28, dmgVsSoft: 0.48, burstRounds: 1 },
  'lav-25': { rangeM: 2_900, cooldownS: 4.5, dmgVsArmour: 0.20, dmgVsSoft: 0.42, burstRounds: 3 },
  m113: { rangeM: 3_500, cooldownS: 7.5, dmgVsArmour: 0.36, dmgVsSoft: 0.45, burstRounds: 1 },
  'm163-vads': { rangeM: 2_400, cooldownS: 3.8, dmgVsArmour: 0.08, dmgVsSoft: 0.34, burstRounds: 4 },
  'zsu-23-4': { rangeM: 2_400, cooldownS: 3.8, dmgVsArmour: 0.08, dmgVsSoft: 0.34, burstRounds: 4 },
  'spg-2s3': { rangeM: 12_000, minRangeM: 1_200, cooldownS: 10.5, dmgVsArmour: 0.16, dmgVsSoft: 0.32, burstRounds: 1, indirect: true },
  m109: { rangeM: 12_000, minRangeM: 1_200, cooldownS: 10.5, dmgVsArmour: 0.16, dmgVsSoft: 0.32, burstRounds: 1, indirect: true },
  'bm-21': { rangeM: 12_000, minRangeM: 1_400, cooldownS: 13.0, dmgVsArmour: 0.14, dmgVsSoft: 0.36, burstRounds: 2, indirect: true },
};

const CONVOY_SPEED_MS = 9.5; // ~34 km/h realistic Cold War tracked/wheeled column road march along Route 1
const SUPPLY_CONVOY_SPEED_MS = 12.5; // ~45 km/h wheeled rear-area Ural/KamAZ logistics shuttle
const UNDERWAY_SHIP_SPEED_MS = 7.2; // ~14 kt cruising speed for non-anchored warships & Kiev carrier
const ACTIVE_TRACER_RANGE_M = 34_000;
const COMBAT_HALT_RADIUS_M = 3_200;
const MAX_AMBIENT_TRACERS = 96;
const MAX_AMBIENT_BURSTS = 48;
const GRAVITY_MS2 = 9.81;

/** Closest arc-length progress fraction (0..1) along a route polyline. */
export function routeProgressFraction(
  x: number,
  y: number,
  route: ReadonlyArray<RouteWaypoint>,
): number {
  if (route.length < 2) return 0;
  let total = 0;
  const segLens: number[] = [];
  for (let i = 0; i < route.length - 1; i++) {
    const a = route[i]!;
    const b = route[i + 1]!;
    const l = Math.hypot(b.x - a.x, b.y - a.y);
    segLens.push(l);
    total += l;
  }
  if (total <= 1e-3) return 0;
  let bestSeg = 0;
  let bestT = 0;
  let bestD2 = Infinity;
  for (let i = 0; i < route.length - 1; i++) {
    const a = route[i]!;
    const b = route[i + 1]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const t = len2 > 1e-3 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / len2)) : 0;
    const px = a.x + dx * t;
    const py = a.y + dy * t;
    const d2 = (x - px) * (x - px) + (y - py) * (y - py);
    if (d2 < bestD2) {
      bestD2 = d2;
      bestSeg = i;
      bestT = t;
    }
  }
  let acc = 0;
  for (let i = 0; i < bestSeg; i++) acc += segLens[i]!;
  acc += segLens[bestSeg]! * bestT;
  return Math.max(0, Math.min(1, acc / total));
}

/**
 * Find the forward travel bearing (compass radians: 0 = North, +π/2 = East) along a route polyline
 * from world position `(x, y)` toward the next waypoint (west when `reverse = false`, east when `reverse = true`).
 */
export function routeAdvanceBearing(
  x: number,
  y: number,
  route: ReadonlyArray<RouteWaypoint>,
  reverse = false,
): { ux: number; uy: number; headingRad: number; remainingM: number } {
  if (route.length < 2) return { ux: reverse ? 1 : -1, uy: 0, headingRad: ((reverse ? 90 : 270) * Math.PI) / 180, remainingM: 0 };

  // Find the closest point along any segment [i, i+1]
  let bestSeg = 0;
  let bestDist2 = Infinity;
  let bestT = 0;
  for (let i = 0; i < route.length - 1; i++) {
    const a = route[i]!;
    const b = route[i + 1]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const t = len2 > 1e-3 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / len2)) : 0;
    const px = a.x + dx * t;
    const py = a.y + dy * t;
    const d2 = (x - px) * (x - px) + (y - py) * (y - py);
    if (d2 < bestDist2) {
      bestDist2 = d2;
      bestSeg = i;
      bestT = t;
    }
  }

  let targetIdx = reverse ? bestSeg : bestSeg + 1;
  if (!reverse && bestT > 0.92 && targetIdx + 1 < route.length) targetIdx++;
  if (reverse && bestT < 0.08 && targetIdx - 1 >= 0) targetIdx--;
  const goal = route[targetIdx]!;
  const gx = goal.x - x;
  const gy = goal.y - y;
  const dist = Math.hypot(gx, gy);
  if (dist < 150) {
    const endWp = reverse ? route[0]! : route[route.length - 1]!;
    const lx = endWp.x - x;
    const ly = endWp.y - y;
    const ld = Math.hypot(lx, ly);
    if (ld < 150) return { ux: 0, uy: 0, headingRad: ((reverse ? 90 : 270) * Math.PI) / 180, remainingM: 0 };
    return { ux: lx / ld, uy: ly / ld, headingRad: Math.atan2(lx, ly), remainingM: ld };
  }
  const ux = gx / dist;
  const uy = gy / dist;
  return { ux, uy, headingRad: Math.atan2(ux, uy), remainingM: dist };
}

export class GroundWarSystem {
  readonly zones: BattleZone[];
  readonly tracers: AmbientTracer[] = [];
  readonly bursts: AmbientBurst[] = [];
  private readonly combatEvents: GroundCombatEvent[] = [];
  private readonly unitCooldowns = new Map<string, number>();
  private readonly routes: GroundWarConfig['routes'];
  private readonly hostilitiesOpen: boolean;
  private readonly combatRangeM: number;
  private readonly rng: Rng;
  private nextId = 1;
  private clockS = 0;
  private combatAccS = 0;

  constructor(cfg: GroundWarConfig) {
    this.zones = cfg.zones.map((z) => ({ ...z }));
    this.routes = cfg.routes;
    this.hostilitiesOpen = cfg.hostilitiesOpen;
    this.combatRangeM = cfg.combatRangeM ?? 55_000;
    this.rng = new Rng(((cfg.seed ?? 1986) ^ 0x47574152) >>> 0 || 1);
  }

  /** Drain physical unit-vs-unit ground combat kill events accumulated since the last drain. */
  drainEvents(): GroundCombatEvent[] {
    if (this.combatEvents.length === 0) return [];
    const out = this.combatEvents.slice();
    this.combatEvents.length = 0;
    return out;
  }

  /** Inject visible glowing rocket/cannon tracer streaks for a live AI CAS dive attack run. */
  spawnCasSalvo(origin: Vec3, impact: Vec3, team: 'blue' | 'red'): void {
    const dx = impact.x - origin.x;
    const dy = impact.y - origin.y;
    const dz = impact.z - origin.z;
    const dist = Math.max(10, Math.hypot(dx, dy, dz));
    const speed = 520;
    const ux = dx / dist;
    const uy = dy / dist;
    const uz = dz / dist;
    for (let k = 0; k < 5 && this.tracers.length < MAX_AMBIENT_TRACERS; k++) {
      const lead = k * 0.055;
      const spreadX = (this.rng.next() - 0.5) * 14;
      const spreadY = (this.rng.next() - 0.5) * 14;
      const vx = ux * speed + spreadX;
      const vy = uy * speed + spreadY;
      const vz = uz * speed;
      this.tracers.push({
        id: this.nextId++,
        pos: { x: origin.x + vx * lead, y: origin.y + vy * lead, z: origin.z + vz * lead },
        vel: { x: vx, y: vy, z: vz },
        ageS: 0,
        maxAgeS: Math.min(2.6, dist / speed + 0.15),
        faction: team === 'blue' ? 'nato' : 'soviet',
      });
    }
  }

  private emitDirectedTracers(shooter: GroundTarget, victim: GroundTarget, rounds: number, isSoviet: boolean): void {
    const ox = shooter.pos.x;
    const oy = shooter.pos.y;
    const oz = shooter.pos.z + 2.2;
    if (this.bursts.length < MAX_AMBIENT_BURSTS) {
      this.bursts.push({ id: this.nextId++, pos: { x: ox, y: oy, z: oz }, ageS: 0, maxAgeS: 0.45, scale: 0.38, kind: 'muzzle-flash' });
    }
    const dx = victim.pos.x - ox;
    const dy = victim.pos.y - oy;
    const dz = (victim.pos.z + 1.5) - oz;
    const horiz = Math.max(20, Math.hypot(dx, dy));
    const speed = 460;
    const flightT = Math.min(4.0, horiz / speed);
    const vx0 = (dx / horiz) * speed;
    const vy0 = (dy / horiz) * speed;
    const vz0 = dz / Math.max(0.2, flightT) + 0.5 * (GRAVITY_MS2 * 0.6) * flightT;
    const n = Math.max(1, Math.min(4, rounds));
    for (let k = 0; k < n && this.tracers.length < MAX_AMBIENT_TRACERS; k++) {
      const lead = k * 0.065;
      const vx = vx0 + (this.rng.next() - 0.5) * 12;
      const vy = vy0 + (this.rng.next() - 0.5) * 12;
      const vz = vz0 + (this.rng.next() - 0.5) * 6;
      this.tracers.push({
        id: this.nextId++,
        pos: { x: ox + vx * lead, y: oy + vy * lead, z: oz + vz * lead },
        vel: { x: vx, y: vy, z: vz },
        ageS: 0,
        maxAgeS: Math.max(0.8, flightT + 0.25),
        faction: isSoviet ? 'soviet' : 'nato',
      });
    }
  }

  /** Step live ground convoy movement, shuttles, underway ship steaming, real unit-vs-unit combat & ambient effects. */
  step(
    dt: number,
    ground: ReadonlyArray<GroundTarget>,
    observerPos: Vec3,
    groundAt: (x: number, y: number) => number,
  ): void {
    if (dt <= 0) return;
    this.clockS += dt;

    // 1. Live Ground Forces, Amphibious Landing Craft Shuttles & Underway Ships
    const liveUids = new Set<string>();
    const natoGround: GroundTarget[] = [];
    const sovietCombatGround: GroundTarget[] = [];
    const supplyConvoys = new Map<string, GroundTarget[]>();

    for (const gt of ground) {
      if (gt.destroyed) continue;
      liveUids.add(gt.uid);
      const isCombatKind = gt.type.kind === 'armour' || gt.type.kind === 'vehicle' || gt.type.kind === 'spaag' || gt.type.kind === 'sam' || gt.type.kind === 'radar';
      if (isCombatKind && gt.type.faction === 'nato') natoGround.push(gt);
      else if (isCombatKind && gt.type.faction === 'soviet') sovietCombatGround.push(gt);
      if (gt.supplyShuttle && gt.frontId) {
        const list = supplyConvoys.get(gt.supplyShuttle.convoyId) ?? [];
        list.push(gt);
        supplyConvoys.set(gt.supplyShuttle.convoyId, list);
      }
    }

    // Identify any frontline Soviet armour column actively engaged within 3.2 km of live NATO ground defenders
    const engagedFronts = new Set<'north' | 'south'>();
    if (this.hostilitiesOpen && natoGround.length > 0) {
      for (const s of sovietCombatGround) {
        if (!s.mobile || !s.frontId || s.supplyShuttle) continue;
        for (const n of natoGround) {
          if (Math.hypot(n.pos.x - s.pos.x, n.pos.y - s.pos.y) <= COMBAT_HALT_RADIUS_M) {
            engagedFronts.add(s.frontId);
            break;
          }
        }
      }
    }

    const formationBearings = new Map<string, { ux: number; uy: number; headingRad: number; remainingM: number }>();

    for (const gt of ground) {
      if (gt.destroyed) continue;

      // (a) Aist/Ondatra amphibious landing craft shuttling between 37th LSD ships and Hornafjörður beach
      if (gt.amphibShuttle) {
        const sh = gt.amphibShuttle;
        if (sh.leg === 'unloading' || sh.leg === 'loading') {
          gt.anchored = true;
          sh.waitRemainingS = Math.max(0, sh.waitRemainingS - dt);
          if (sh.waitRemainingS <= 0) {
            sh.leg = sh.leg === 'unloading' ? 'to-ship' : 'to-beach';
            gt.anchored = false;
          }
        } else {
          gt.anchored = false;
          const destX = sh.leg === 'to-beach' ? sh.beachX : sh.shipX;
          const destY = sh.leg === 'to-beach' ? sh.beachY : sh.shipY;
          const dx = destX - gt.pos.x;
          const dy = destY - gt.pos.y;
          const dist = Math.hypot(dx, dy);
          if (dist > 1) gt.headingRad = Math.atan2(dx, dy);
          const stepD = Math.min(dist, sh.speedMs * dt);
          const nx = dist > 1 ? gt.pos.x + (dx / dist) * stepD : gt.pos.x;
          const ny = dist > 1 ? gt.pos.y + (dy / dist) * stepD : gt.pos.y;
          const hitLand = sh.leg === 'to-beach' && groundAt(nx, ny) > 0.12;
          if (dist <= 180 || hitLand) {
            sh.leg = sh.leg === 'to-beach' ? 'unloading' : 'loading';
            sh.waitRemainingS = 20;
            gt.anchored = true;
          } else {
            gt.pos.x = nx;
            gt.pos.y = ny;
            gt.pos.z = 0;
          }
        }
        continue;
      }

      if (gt.type.kind === 'ship' && !gt.anchored) {
        // Underway warship / Kiev carrier steams steadily along its heading (only over open water)
        const nx = gt.pos.x + Math.sin(gt.headingRad) * UNDERWAY_SHIP_SPEED_MS * dt;
        const ny = gt.pos.y + Math.cos(gt.headingRad) * UNDERWAY_SHIP_SPEED_MS * dt;
        if (groundAt(nx, ny) <= 0.1) {
          gt.pos.x = nx;
          gt.pos.y = ny;
          gt.pos.z = 0;
        }
        continue;
      }

      if (gt.mobile && gt.frontId && !gt.supplyShuttle && (gt.haltedRemainingS ?? 0) <= 0 && !gt.scoot?.active && !engagedFronts.has(gt.frontId)) {
        // Group formation cohesion: all spearhead units sharing frontId march together unless pinned in combat!
        let dir = formationBearings.get(gt.frontId);
        if (!dir) {
          const route = gt.frontId === 'north' ? this.routes.north : this.routes.south;
          dir = routeAdvanceBearing(gt.pos.x, gt.pos.y, route);
          formationBearings.set(gt.frontId, dir);
        }
        if (dir.remainingM > 250) {
          const nx = gt.pos.x + dir.ux * CONVOY_SPEED_MS * dt;
          const ny = gt.pos.y + dir.uy * CONVOY_SPEED_MS * dt;
          const nz = groundAt(nx, ny);
          if (nz > 0.2) {
            gt.pos.x = nx;
            gt.pos.y = ny;
            gt.pos.z = nz;
            gt.headingRad = dir.headingRad;
          }
        }
      }
    }

    // (b) Step rear-area Soviet Route 1 logistics supply shuttles cohesively per convoy
    for (const convoy of supplyConvoys.values()) {
      const lead = convoy[0]!;
      const sh = lead.supplyShuttle!;
      const route = lead.frontId === 'north' ? this.routes.north : this.routes.south;
      if (route.length < 2) continue;

      if (sh.waitRemainingS > 0) {
        for (const u of convoy) {
          u.supplyShuttle!.waitRemainingS = Math.max(0, u.supplyShuttle!.waitRemainingS - dt);
          u.haltedRemainingS = Math.max(u.haltedRemainingS ?? 0, 0.25);
        }
        continue;
      }

      const anyStruckHalt = convoy.some((u) => (u.haltedRemainingS ?? 0) > 0);
      if (anyStruckHalt) continue;

      const pct = routeProgressFraction(lead.pos.x, lead.pos.y, route) * 100;
      if (sh.direction === 1 && pct >= sh.maxPct) {
        for (const u of convoy) {
          u.supplyShuttle!.direction = -1;
          u.supplyShuttle!.waitRemainingS = 15;
          u.haltedRemainingS = Math.max(u.haltedRemainingS ?? 0, 0.25);
        }
        continue;
      }
      if (sh.direction === -1 && pct <= sh.minPct) {
        for (const u of convoy) {
          u.supplyShuttle!.direction = 1;
          u.supplyShuttle!.waitRemainingS = 15;
          u.haltedRemainingS = Math.max(u.haltedRemainingS ?? 0, 0.25);
        }
        continue;
      }

      const dir = routeAdvanceBearing(lead.pos.x, lead.pos.y, route, sh.direction === -1);
      if (dir.remainingM <= 50 && dir.ux === 0 && dir.uy === 0) {
        for (const u of convoy) {
          u.supplyShuttle!.direction = sh.direction === 1 ? -1 : 1;
          u.supplyShuttle!.waitRemainingS = 15;
        }
        continue;
      }
      for (const u of convoy) {
        const nx = u.pos.x + dir.ux * SUPPLY_CONVOY_SPEED_MS * dt;
        const ny = u.pos.y + dir.uy * SUPPLY_CONVOY_SPEED_MS * dt;
        const nz = groundAt(nx, ny);
        if (nz > 0.2) {
          u.pos.x = nx;
          u.pos.y = ny;
          u.pos.z = nz;
          u.headingRad = dir.headingRad;
        }
      }
    }

    // (c) Physical unit-vs-unit direct & artillery ground combat at 1 Hz
    this.combatAccS += dt;
    if (this.hostilitiesOpen && natoGround.length > 0 && sovietCombatGround.length > 0 && this.combatAccS >= 1.0) {
      const stepC = Math.min(2.5, this.combatAccS);
      this.combatAccS = 0;

      const stepSide = (shooters: ReadonlyArray<GroundTarget>, targets: ReadonlyArray<GroundTarget>, shooterFaction: 'soviet' | 'nato') => {
        const victimFaction: 'soviet' | 'nato' = shooterFaction === 'soviet' ? 'nato' : 'soviet';
        for (const s of shooters) {
          if (s.destroyed) continue;
          if (Math.hypot(s.pos.x - observerPos.x, s.pos.y - observerPos.y) > this.combatRangeM) continue;
          const prof = GROUND_COMBAT_PROFILES[s.type.id];
          if (!prof) continue;

          const cd = (this.unitCooldowns.get(s.uid) ?? (this.rng.next() * prof.cooldownS * 0.6)) - stepC;
          if (cd > 0) {
            this.unitCooldowns.set(s.uid, cd);
            continue;
          }

          let bestTgt: GroundTarget | null = null;
          let bestDist = prof.rangeM;
          const minR = prof.minRangeM ?? 0;
          for (const v of targets) {
            if (v.destroyed) continue;
            const d = Math.hypot(v.pos.x - s.pos.x, v.pos.y - s.pos.y);
            if (d >= minR && d <= bestDist) {
              bestDist = d;
              bestTgt = v;
            }
          }
          if (!bestTgt) {
            this.unitCooldowns.set(s.uid, 1.5);
            continue;
          }

          this.unitCooldowns.set(s.uid, prof.cooldownS * (0.85 + 0.30 * this.rng.next()));
          if (!prof.indirect) {
            s.headingRad = Math.atan2(bestTgt.pos.x - s.pos.x, bestTgt.pos.y - s.pos.y);
            this.emitDirectedTracers(s, bestTgt, prof.burstRounds, shooterFaction === 'soviet');
          } else {
            if (this.bursts.length < MAX_AMBIENT_BURSTS) {
              this.bursts.push({ id: this.nextId++, pos: { x: s.pos.x, y: s.pos.y, z: s.pos.z + 2.5 }, ageS: 0, maxAgeS: 0.45, scale: 0.42, kind: 'muzzle-flash' });
            }
            for (let p = 0; p < 2 && this.bursts.length < MAX_AMBIENT_BURSTS; p++) {
              const bx = bestTgt.pos.x + (this.rng.next() - 0.5) * 48;
              const by = bestTgt.pos.y + (this.rng.next() - 0.5) * 48;
              this.bursts.push({
                id: this.nextId++,
                pos: { x: bx, y: by, z: Math.max(0, groundAt(bx, by)) + 1.5 },
                ageS: 0,
                maxAgeS: 6.5,
                scale: 1.05,
                kind: 'artillery',
              });
            }
          }

          const baseHit = prof.indirect ? 0.32 : 0.44;
          const smokeMult = isTargetObscuredBySmoke(bestTgt, ground) ? 0.55 : 1.0;
          if (!this.rng.chance(baseHit * smokeMult)) continue;

          const baseDmg = bestTgt.type.kind === 'armour' ? prof.dmgVsArmour : prof.dmgVsSoft;
          const dmg = baseDmg * (0.8 + 0.4 * this.rng.next());
          bestTgt.damage = Math.min(1, bestTgt.damage + dmg);
          if (!prof.indirect && this.bursts.length < MAX_AMBIENT_BURSTS) {
            this.bursts.push({
              id: this.nextId++,
              pos: { x: bestTgt.pos.x, y: bestTgt.pos.y, z: bestTgt.pos.z + 2 },
              ageS: 0,
              maxAgeS: 4.5,
              scale: 0.72,
              kind: 'secondary',
            });
          }

          if (bestTgt.damage >= 1) {
            bestTgt.destroyed = true;
            bestTgt.burning = bestTgt.type.burns;
            bestTgt.killedBy = s.type.faction === 'nato' ? 'allied' : 'soviet';
            if (this.bursts.length < MAX_AMBIENT_BURSTS) {
              this.bursts.push({
                id: this.nextId++,
                pos: { x: bestTgt.pos.x, y: bestTgt.pos.y, z: bestTgt.pos.z + 2.5 },
                ageS: 0,
                maxAgeS: 6.5,
                scale: 1.25,
                kind: 'secondary',
              });
            }
            this.combatEvents.push({
              kind: 'groundBattleKill',
              timeS: this.clockS,
              killerUid: s.uid,
              killerName: s.type.name,
              killerFaction: shooterFaction,
              victimUid: bestTgt.uid,
              victimName: bestTgt.type.name,
              victimFaction,
              pos: { ...bestTgt.pos },
            });
          } else if (canDeployTuchaSmoke(bestTgt) && (bestTgt.smokeCharges ?? 1) > 0 && (bestTgt.smokeRemainingS ?? 0) <= 0) {
            bestTgt.smokeRemainingS = 14;
            bestTgt.smokeCharges = Math.max(0, (bestTgt.smokeCharges ?? 1) - 1);
          }
        }
      };

      stepSide(sovietCombatGround, natoGround, 'soviet');
      stepSide(natoGround, sovietCombatGround, 'nato');
    }

    // 2. Step existing ambient tracers and bursts
    for (let i = this.tracers.length - 1; i >= 0; i--) {
      const tr = this.tracers[i]!;
      tr.ageS += dt;
      const gScale = tr.faction === 'flare-green' || tr.faction === 'flare-red' ? 0.35 : 0.6;
      tr.pos.x += tr.vel.x * dt;
      tr.pos.y += tr.vel.y * dt;
      tr.pos.z += tr.vel.z * dt;
      tr.vel.z -= GRAVITY_MS2 * gScale * dt;
      if (tr.ageS >= tr.maxAgeS || tr.pos.z < groundAt(tr.pos.x, tr.pos.y) - 2) {
        this.tracers.splice(i, 1);
      }
    }

    for (let i = this.bursts.length - 1; i >= 0; i--) {
      const b = this.bursts[i]!;
      b.ageS += dt;
      if (b.ageS >= b.maxAgeS) this.bursts.splice(i, 1);
    }

    // 3. Spawn new ambient tracers, artillery bursts, and signal flares for nearby active zones
    for (const z of this.zones) {
      const dist = Math.hypot(z.x - observerPos.x, z.y - observerPos.y);
      if (dist > ACTIVE_TRACER_RANGE_M) continue;
      if (z.requireUnitUid && !liveUids.has(z.requireUnitUid)) continue;

      // Signal flares (allowed at QRA alert zones even without ground battle)
      if (z.flareRateHz > 0 && this.tracers.length < MAX_AMBIENT_TRACERS && this.rng.next() < z.flareRateHz * dt) {
        const ang = this.rng.next() * Math.PI * 2;
        const r = this.rng.next() * z.radiusM * 0.6;
        const fx = z.x + Math.cos(ang) * r;
        const fy = z.y + Math.sin(ang) * r;
        const fz = Math.max(0, groundAt(fx, fy)) + 2;
        this.tracers.push({
          id: this.nextId++,
          pos: { x: fx, y: fy, z: fz },
          vel: { x: (this.rng.next() - 0.5) * 26, y: (this.rng.next() - 0.5) * 26, z: 58 + this.rng.next() * 24 },
          ageS: 0,
          maxAgeS: 4.5 + this.rng.next() * 2.0,
          faction: z.kind === 'evac-burn-pit' ? 'flare-red' : (this.rng.next() < 0.72 ? 'flare-green' : 'flare-red'),
        });
      }

      if (!this.hostilitiesOpen) continue;

      // Ambient tracer bursts (short 2-4 round ribbons arcing across the battle zone)
      if (z.tracerRateHz > 0 && this.tracers.length < MAX_AMBIENT_TRACERS && this.rng.next() < z.tracerRateHz * dt) {
        const isNatoReply = z.twoSided && this.rng.next() < 0.45;
        const bearing = (isNatoReply ? z.fireBearingRad + Math.PI : z.fireBearingRad) + (this.rng.next() - 0.5) * 0.72;
        const sideOffset = (isNatoReply ? 1 : -1) * z.radiusM * (0.18 + this.rng.next() * 0.28);
        const lateral = (this.rng.next() - 0.5) * z.radiusM * 0.85;
        const sinB = Math.sin(z.fireBearingRad);
        const cosB = Math.cos(z.fireBearingRad);
        const ox = z.x + sinB * sideOffset + cosB * lateral;
        const oy = z.y + cosB * sideOffset - sinB * lateral;
        const oz = Math.max(0, groundAt(ox, oy)) + 2.5;
        const elevRad = (4 + this.rng.next() * 14) * (Math.PI / 180);
        const speed = 320 + this.rng.next() * 140;
        const burstCount = 2 + Math.floor(this.rng.next() * 3);
        for (let k = 0; k < burstCount && this.tracers.length < MAX_AMBIENT_TRACERS; k++) {
          const jitterB = bearing + (this.rng.next() - 0.5) * 0.04;
          const jitterE = elevRad + (this.rng.next() - 0.5) * 0.03;
          const vx = Math.sin(jitterB) * Math.cos(jitterE) * speed;
          const vy = Math.cos(jitterB) * Math.cos(jitterE) * speed;
          const vz = Math.sin(jitterE) * speed;
          const leadS = k * 0.07;
          this.tracers.push({
            id: this.nextId++,
            pos: { x: ox + vx * leadS, y: oy + vy * leadS, z: oz + vz * leadS },
            vel: { x: vx, y: vy, z: vz },
            ageS: 0,
            maxAgeS: 1.5 + this.rng.next() * 1.1,
            faction: isNatoReply ? 'nato' : 'soviet',
          });
        }
      }

      // Artillery / naval shore-bombardment impact flashes & smoke puffs
      if (z.artilleryRateHz > 0 && this.bursts.length < MAX_AMBIENT_BURSTS && this.rng.next() < z.artilleryRateHz * dt) {
        const ang = this.rng.next() * Math.PI * 2;
        const r = Math.sqrt(this.rng.next()) * z.radiusM;
        const bx = z.x + Math.cos(ang) * r;
        const by = z.y + Math.sin(ang) * r;
        const bz = Math.max(0, groundAt(bx, by)) + 1.5;
        const isNaval = z.kind === 'shore-bombardment';
        this.bursts.push({
          id: this.nextId++,
          pos: { x: bx, y: by, z: bz },
          ageS: 0,
          maxAgeS: isNaval ? 9.5 : 7.0,
          scale: isNaval ? 1.45 : (0.85 + this.rng.next() * 0.5),
          kind: isNaval ? 'naval-shell' : 'artillery',
        });
      }
    }
  }
}
