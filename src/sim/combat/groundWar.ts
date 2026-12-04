import { Rng } from '../battle/rng';
import type { Vec3 } from '../vec';
import type { GroundTarget } from './groundTargets';

// Pure-TypeScript Living Ground War & Battlefield Atmosphere Simulation (zero DOM / three.js).
//
// Drives three stage-accurate, distance-culled battlefield behaviours during live sorties:
//  1. Live Convoy & Naval Movement: Soviet armoured columns roll realistically west along Route 1
//     (NORTH_ROUTE / SOUTH_ROUTE) toward Reykjavík, and underway (non-anchored) Soviet warships
//     steam steadily across the sea. Destroyed units halt immediately.
//  2. Ambient Battlefield Tracers & Artillery/Shore Bombardment: Stage-gated gunfire arcs, BM-21
//     Grad / 2S3 artillery salvos, Murmansk 152mm shore bombardment, two-sided firefights once
//     NATO Marine airlift relief arrives (T+48h), and Keflavík QRA scramble flares.
//  3. Persistent Smoke Plumes & Battlefield Fires: Stage-accurate smoke/fire sites (eg. burning
//     Reykjavík on Evacuation, beachhead haze, cratered Soviet airheads, burning roadblocks)
//     culled by distance so particle pools stay light and crisp.

export interface RouteWaypoint {
  name: string;
  x: number;
  y: number;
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
  /** True once hostilities are open; when false, battlefield tracers/artillery stay silent. */
  hostilitiesOpen: boolean;
  /** Seed for deterministic ambient activity. */
  seed?: number;
}

const CONVOY_SPEED_MS = 9.5; // ~34 km/h realistic Cold War tracked/wheeled column road march along Route 1
const UNDERWAY_SHIP_SPEED_MS = 7.2; // ~14 kt cruising speed for non-anchored warships & Kiev carrier
const ACTIVE_TRACER_RANGE_M = 34_000;
const MAX_AMBIENT_TRACERS = 90;
const MAX_AMBIENT_BURSTS = 48;
const GRAVITY_MS2 = 9.81;

/**
 * Find the forward travel bearing (compass radians: 0 = North, +π/2 = East) along a route polyline
 * from world position `(x, y)` toward the next waypoint west toward Reykjavík.
 */
export function routeAdvanceBearing(
  x: number,
  y: number,
  route: ReadonlyArray<RouteWaypoint>,
): { ux: number; uy: number; headingRad: number; remainingM: number } {
  if (route.length < 2) return { ux: -1, uy: 0, headingRad: (270 * Math.PI) / 180, remainingM: 0 };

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

  // Aim toward the end of the current segment (or the next waypoint if already within 1.5 km of the vertex)
  let targetIdx = bestSeg + 1;
  if (bestT > 0.92 && targetIdx + 1 < route.length) targetIdx++;
  const goal = route[targetIdx]!;
  const gx = goal.x - x;
  const gy = goal.y - y;
  const dist = Math.hypot(gx, gy);
  if (dist < 150) {
    const last = route[route.length - 1]!;
    const lx = last.x - x;
    const ly = last.y - y;
    const ld = Math.hypot(lx, ly);
    if (ld < 150) return { ux: 0, uy: 0, headingRad: (270 * Math.PI) / 180, remainingM: 0 };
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
  private readonly routes: GroundWarConfig['routes'];
  private readonly hostilitiesOpen: boolean;
  private readonly rng: Rng;
  private nextId = 1;
  private clockS = 0;

  constructor(cfg: GroundWarConfig) {
    this.zones = cfg.zones.map((z) => ({ ...z }));
    this.routes = cfg.routes;
    this.hostilitiesOpen = cfg.hostilitiesOpen;
    this.rng = new Rng(((cfg.seed ?? 1986) ^ 0x47574152) >>> 0 || 1);
  }

  /** Step live ground convoy movement, underway ship steaming, and distance-culled ambient battlefield activity. */
  step(
    dt: number,
    ground: ReadonlyArray<GroundTarget>,
    observerPos: Vec3,
    groundAt: (x: number, y: number) => number,
  ): void {
    if (dt <= 0) return;
    this.clockS += dt;

    // 1. Advance live mobile Soviet ground columns along Route 1 & underway ships across the ocean
    const liveUids = new Set<string>();
    const formationBearings = new Map<string, { ux: number; uy: number; headingRad: number; remainingM: number }>();

    for (const gt of ground) {
      if (gt.destroyed) continue;
      liveUids.add(gt.uid);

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

      if (gt.mobile && gt.frontId && (gt.haltedRemainingS ?? 0) <= 0 && !gt.scoot?.active) {
        // Group formation cohesion: all units sharing the same frontId march in sync so convoy spacing stays crisp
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
          // Stay on land (never drive into fjords/ocean)
          if (nz > 0.2) {
            gt.pos.x = nx;
            gt.pos.y = ny;
            gt.pos.z = nz;
            gt.headingRad = dir.headingRad;
          }
        }
      }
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
