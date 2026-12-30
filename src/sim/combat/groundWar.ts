import { SOVIET_NIGHT_PACE } from '../nightMarch';
import { Rng } from '../battle/rng';
import { K_OPTICAL, lineOfSight, type LosTerrain } from '../sensors/lineOfSight';
import type { AtmosphereField } from '../sensors/transmission';
import type { Vec3 } from '../vec';
import { bridgeDeck, bridgeLengthM, bridgeRoadHeight, bridgeUid, canSwim, settleBridge, type BridgeDeck, type BridgeSite } from './bridges';
import { canDeployTuchaSmoke, isTargetObscuredBySmoke, type GroundTarget, type GroundTargetType } from './groundTargets';
import { AirWatch, isAirDefence, type WatchedJet } from './takeCover';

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
//  4. AI CAS Salvo Visualization: Glowing rocket/cannon tracer streaks triggered by live Su-25/Mi-24V/TSR-2 runs.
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

export interface DisembarkQueueItem {
  uid: string;
  type: GroundTargetType;
  frontId: 'north' | 'south';
  formationId: string;
  hullName?: string;
}

export interface GroundWarConfig {
  zones: BattleZone[];
  routes: {
    north: ReadonlyArray<RouteWaypoint>;
    south: ReadonlyArray<RouteWaypoint>;
  };
  /** True once hostilities are open; when false, battlefield tracers/artillery/ground combat stay silent. */
  hostilitiesOpen: boolean;
  /** Too dark for Soviet vehicles to drive at their daytime pace. */
  dark?: boolean;
  /** How fast the road drives at this part of the way (0..1), against an ordinary gravel road. */
  roadPace?: (routeId: 'north' | 'south', frac: number) => number;
  /** Seed for deterministic ambient activity & combat rolls. */
  seed?: number;
  /** Max distance from observerPos at which physical unit-vs-unit ground combat resolves (default 55 km). */
  combatRangeM?: number;
  /** Optional terrain LOS provider so direct-fire tank/IFV shots respect volcanic ridges. */
  los?: LosTerrain | null;
  /** Dry-land beach and port feeder polylines connecting landings/quays to Route 1. */
  feeders?: {
    southBeach?: ReadonlyArray<{ x: number; y: number }>;
    reykjavikPort?: ReadonlyArray<{ x: number; y: number }>;
  };
  /** Road bridges on the routes. The ones that are down are told by their ground targets. */
  bridges?: ReadonlyArray<BridgeSite>;
  /** Queued manifested vehicles awaiting real-time beach/port disembarkation during the sortie. */
  disembarkQueue?: {
    sovietBeach?: DisembarkQueueItem[];
    natoPort?: DisembarkQueueItem[];
  };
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
  't-55a': { rangeM: 3_000, cooldownS: 7.5, dmgVsArmour: 0.24, dmgVsSoft: 0.48, burstRounds: 1 },
  'bmd-1': { rangeM: 2_400, cooldownS: 6.0, dmgVsArmour: 0.18, dmgVsSoft: 0.32, burstRounds: 1 },
  'btr-60pb': { rangeM: 2_400, cooldownS: 4.6, dmgVsArmour: 0.10, dmgVsSoft: 0.34, burstRounds: 3 },
  'btr-zd': { rangeM: 2_200, cooldownS: 4.2, dmgVsArmour: 0.07, dmgVsSoft: 0.32, burstRounds: 4 },
  'pt-76': { rangeM: 2_600, cooldownS: 5.5, dmgVsArmour: 0.16, dmgVsSoft: 0.36, burstRounds: 2 },
  'btr-80': { rangeM: 2_500, cooldownS: 4.6, dmgVsArmour: 0.10, dmgVsSoft: 0.34, burstRounds: 3 },
  scorpion: { rangeM: 3_200, cooldownS: 5.8, dmgVsArmour: 0.28, dmgVsSoft: 0.48, burstRounds: 1 },
  'lav-25': { rangeM: 2_900, cooldownS: 4.5, dmgVsArmour: 0.20, dmgVsSoft: 0.42, burstRounds: 3 },
  m113: { rangeM: 3_500, cooldownS: 7.5, dmgVsArmour: 0.36, dmgVsSoft: 0.45, burstRounds: 1 },
  'm163-vads': { rangeM: 2_400, cooldownS: 3.8, dmgVsArmour: 0.08, dmgVsSoft: 0.34, burstRounds: 4 },
  'zsu-23-4': { rangeM: 2_400, cooldownS: 3.8, dmgVsArmour: 0.08, dmgVsSoft: 0.34, burstRounds: 4 },
  'spg-2s3': { rangeM: 12_000, minRangeM: 1_200, cooldownS: 10.5, dmgVsArmour: 0.16, dmgVsSoft: 0.32, burstRounds: 1, indirect: true },
  'spg-2s1': { rangeM: 12_000, minRangeM: 1_200, cooldownS: 9.0, dmgVsArmour: 0.13, dmgVsSoft: 0.28, burstRounds: 1, indirect: true },
  m109: { rangeM: 12_000, minRangeM: 1_200, cooldownS: 10.5, dmgVsArmour: 0.16, dmgVsSoft: 0.32, burstRounds: 1, indirect: true },
  'bm-21': { rangeM: 12_000, minRangeM: 1_400, cooldownS: 13.0, dmgVsArmour: 0.14, dmgVsSoft: 0.36, burstRounds: 2, indirect: true },
};

const CONVOY_SPEED_MS = 9.5; // ~34 km/h realistic Cold War tracked/wheeled column road march along Route 1
const NATO_CONVOY_SPEED_MS = 10.5; // ~38 km/h wheeled/tracked LAV-25 / Scorpion / M113 road march
const SUPPLY_CONVOY_SPEED_MS = 12.5; // ~45 km/h wheeled rear-area Ural/KamAZ logistics shuttle
const OFFROAD_DEPLOY_SPEED_MS = 6.0;
const EVADE_SPEED_MS = 7.2;
const DISEMBARK_SPEED_MS = 6.5;
const CONVOY_MIN_SPACING_M = 38;
/** Soviet columns close up nose to tail when the head of them stops. */
const SOVIET_MIN_SPACING_M = 22;
/** The long bridges of 1986 had a single lane: slow, and one after the other. */
const ONE_LANE_BRIDGE_MS = 4;
/** No two drivers keep quite the same speed, so groups open out and close up again. */
const ownPace = (uid: string): number => {
  let h = 0;
  for (let i = 0; i < uid.length; i++) h = (h * 31 + uid.charCodeAt(i)) >>> 0;
  return 0.93 + (h % 100) / 1000;
};
/** A wreck stops everything behind it until it has been pushed off the embankment. */
const WRECK_STOP_M = 24;
const WRECK_CLEAR_S = [80, 170] as const;
const UNDERWAY_SHIP_SPEED_MS = 7.2; // ~14 kt cruising speed for non-anchored warships & Kiev carrier
const ACTIVE_TRACER_RANGE_M = 34_000;
const COMBAT_HALT_RADIUS_M = 3_400;
const BATTLE_REJOIN_RADIUS_M = 4_200;
const ARTY_ENGAGE_RADIUS_M = 9_500;
const ARTY_REJOIN_RADIUS_M = 10_500;
const MAX_AMBIENT_TRACERS = 96;
const MAX_AMBIENT_BURSTS = 48;
const GRAVITY_MS2 = 9.81;
/** Vehicles stop this far short of a dropped bridge. */
export const BRIDGE_BANK_STOP_M = 25;
/** A PT-76 makes 10 km/h in the water, a BTR-80 nine. */
const SWIM_SPEED_MS = 2.6;
/** How far beside the road swimmers pass the queue and enter the water, and how fast they move over to there. */
const BYPASS_M = 16;
const BYPASS_RATE_MS = 2.2;
/** They leave the road this far before the bank and are back on it as far beyond. */
const BYPASS_LEAD_M = 70;
/** An afloat vehicle's tracks are this far under the surface. */
const SWIM_DRAUGHT_M = 1.0;

interface CompiledRoute {
  pts: ReadonlyArray<RouteWaypoint>;
  cumDistM: Float64Array;
  segLenM: Float64Array;
  segUx: Float64Array;
  segUy: Float64Array;
  totalM: number;
  /** Bounding box [minX, minY, maxX, maxY] of every ROUTE_BLOCK_SEGS segments, so a nearest-point search skips far road. */
  blockBox: Float64Array;
}

const ROUTE_BLOCK_SEGS = 32;

export function compileRoute(pts: ReadonlyArray<RouteWaypoint>): CompiledRoute {
  const n = pts.length;
  const cumDistM = new Float64Array(Math.max(1, n));
  if (n < 2) {
    return { pts, cumDistM, segLenM: new Float64Array(0), segUx: new Float64Array(0), segUy: new Float64Array(0), totalM: 0, blockBox: new Float64Array(0) };
  }
  const segLenM = new Float64Array(n - 1);
  const segUx = new Float64Array(n - 1);
  const segUy = new Float64Array(n - 1);
  let total = 0;
  for (let i = 0; i < n - 1; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    segLenM[i] = len;
    segUx[i] = len > 1e-3 ? dx / len : 1;
    segUy[i] = len > 1e-3 ? dy / len : 0;
    total += len;
    cumDistM[i + 1] = total;
  }
  const blocks = Math.ceil((n - 1) / ROUTE_BLOCK_SEGS);
  const blockBox = new Float64Array(blocks * 4);
  for (let b = 0; b < blocks; b++) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = b * ROUTE_BLOCK_SEGS; i <= Math.min(n - 1, (b + 1) * ROUTE_BLOCK_SEGS); i++) {
      const p = pts[i]!;
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    }
    blockBox.set([minX, minY, maxX, maxY], b * 4);
  }
  return { pts, cumDistM, segLenM, segUx, segUy, totalM: total, blockBox };
}

export function sampleRouteAtDist(
  cr: CompiledRoute,
  rawDistM: number,
  direction: 1 | -1 = 1,
): { x: number; y: number; ux: number; uy: number; headingRad: number; distM: number } {
  if (cr.pts.length === 0) return { x: 0, y: 0, ux: -direction, uy: 0, headingRad: Math.atan2(-direction, 0), distM: 0 };
  if (cr.pts.length === 1 || cr.totalM <= 1e-3) {
    const p = cr.pts[0]!;
    return { x: p.x, y: p.y, ux: -direction, uy: 0, headingRad: Math.atan2(-direction, 0), distM: 0 };
  }
  const d = Math.max(0, Math.min(cr.totalM, rawDistM));
  let lo = 0;
  let hi = cr.segLenM.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cr.cumDistM[mid + 1]! < d) lo = mid + 1;
    else hi = mid;
  }
  const segLen = cr.segLenM[lo]!;
  const t = segLen > 1e-3 ? Math.max(0, Math.min(1, (d - cr.cumDistM[lo]!) / segLen)) : 0;
  const a = cr.pts[lo]!;
  const ux = cr.segUx[lo]! * direction;
  const uy = cr.segUy[lo]! * direction;
  return {
    x: a.x + cr.segUx[lo]! * segLen * t,
    y: a.y + cr.segUy[lo]! * segLen * t,
    ux,
    uy,
    headingRad: Math.atan2(ux, uy),
    distM: d,
  };
}

export function projectOntoRoute(
  cr: CompiledRoute,
  x: number,
  y: number,
  direction: 1 | -1 = 1,
): { distM: number; x: number; y: number; ux: number; uy: number; headingRad: number } {
  if (cr.pts.length < 2 || cr.totalM <= 1e-3) {
    return sampleRouteAtDist(cr, 0, direction);
  }
  let bestSeg = 0;
  let bestT = 0;
  let bestD2 = Infinity;
  const scanBlock = (block: number): void => {
    const end = Math.min(cr.segLenM.length, (block + 1) * ROUTE_BLOCK_SEGS);
    for (let i = block * ROUTE_BLOCK_SEGS; i < end; i++) {
      const a = cr.pts[i]!;
      const len = cr.segLenM[i]!;
      if (len <= 1e-3) continue;
      const dx = cr.segUx[i]! * len;
      const dy = cr.segUy[i]! * len;
      const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (len * len)));
      const px = a.x + dx * t;
      const py = a.y + dy * t;
      const d2 = (x - px) * (x - px) + (y - py) * (y - py);
      if (d2 < bestD2 || (d2 === bestD2 && i < bestSeg)) {
        bestD2 = d2;
        bestSeg = i;
        bestT = t;
      }
    }
  };
  const boxD2 = (block: number): number => {
    const o = block * 4;
    const ex = Math.max(cr.blockBox[o]! - x, 0, x - cr.blockBox[o + 2]!);
    const ey = Math.max(cr.blockBox[o + 1]! - y, 0, y - cr.blockBox[o + 3]!);
    return ex * ex + ey * ey;
  };
  // Nearest box first gives a tight bound, then only boxes that could still beat it.
  const blocks = cr.blockBox.length / 4;
  let first = 0;
  for (let b = 1; b < blocks; b++) if (boxD2(b) < boxD2(first)) first = b;
  scanBlock(first);
  for (let b = 0; b < blocks; b++) if (b !== first && boxD2(b) <= bestD2) scanBlock(b);
  const distM = cr.cumDistM[bestSeg]! + cr.segLenM[bestSeg]! * bestT;
  return sampleRouteAtDist(cr, distM, direction);
}

/** A bridge on a route, by distance along it. `startM` is the end nearer the route's start. */
export interface RouteCrossing {
  site: BridgeSite;
  uid: string;
  startM: number;
  endM: number;
  /** True if the site's end 1 is the one at `startM`. */
  forward: boolean;
}

/** Which of these bridges lie on a route, in order along it. */
export function findCrossings(cr: CompiledRoute, sites: ReadonlyArray<BridgeSite>): RouteCrossing[] {
  const out: RouteCrossing[] = [];
  if (cr.totalM <= 1e-3) return out;
  for (const site of sites) {
    const a = projectOntoRoute(cr, site.x1, site.y1);
    const b = projectOntoRoute(cr, site.x2, site.y2);
    if (Math.hypot(a.x - site.x1, a.y - site.y1) > 15 || Math.hypot(b.x - site.x2, b.y - site.y2) > 15) continue;
    if (Math.abs(b.distM - a.distM) < 1) continue;
    out.push({ site, uid: bridgeUid(site.id), startM: Math.min(a.distM, b.distM), endM: Math.max(a.distM, b.distM), forward: a.distM < b.distM });
  }
  return out.sort((p, q) => p.startM - q.startM);
}

function isDryFlatSpot(x: number, y: number, groundAt: (px: number, py: number) => number, requireDry: boolean): boolean {
  const z = groundAt(x, y);
  if (!requireDry) return true;
  if (z < 0.6) return false;
  const hs = [z, groundAt(x + 25, y), groundAt(x - 25, y), groundAt(x, y + 25), groundAt(x, y - 25)];
  return Math.max(...hs) - Math.min(...hs) <= 7.5;
}

function findDryOffroadSlot(
  roadX: number,
  roadY: number,
  rightX: number,
  rightY: number,
  backX: number,
  backY: number,
  sideSign: number,
  minLat: number,
  maxLat: number,
  backOffsetM: number,
  groundAt: (px: number, py: number) => number,
  rng: Rng,
): { x: number; y: number } {
  const requireDry = groundAt(roadX, roadY) > 0.25;
  const lat = minLat + rng.next() * Math.max(0, maxLat - minLat);
  const alongJitter = (rng.next() - 0.5) * 32;
  const candidates: Array<[number, number]> = [
    [sideSign * lat, backOffsetM + alongJitter],
    [-sideSign * lat, backOffsetM - alongJitter],
    [sideSign * (minLat * 0.75 + 10), backOffsetM * 0.5],
    [-sideSign * (minLat * 0.75 + 10), backOffsetM * 0.5],
    [sideSign * 22, 0],
    [-sideSign * 22, 0],
  ];
  for (const [lOff, bOff] of candidates) {
    const cx = roadX + rightX * lOff + backX * bOff;
    const cy = roadY + rightY * lOff + backY * bOff;
    if (isDryFlatSpot(cx, cy, groundAt, requireDry)) {
      return { x: cx, y: cy };
    }
  }
  return { x: roadX + rightX * sideSign * Math.min(24, minLat), y: roadY + rightY * sideSign * Math.min(24, minLat) };
}

function roleOffroadParams(typeId: string, isArty: boolean): { minLat: number; maxLat: number; backM: number } {
  if (isArty) return { minLat: 30, maxLat: 85, backM: 110 };
  if (typeId === 'kamaz-fuel' || typeId === 'ural-4320' || typeId === 'm35-truck' || typeId === 'mt-lb') {
    return { minLat: 16, maxLat: 36, backM: 55 };
  }
  if (typeId === 'zsu-23-4' || typeId === 'btr-zd' || typeId === 'm163-vads' || typeId === 'sa-8-telar' || typeId === 'sa-13-telar') {
    return { minLat: 26, maxLat: 74, backM: 18 };
  }
  return { minLat: 36, maxLat: 138, backM: 0 };
}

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
  // Waypoints can lie closer together than the look-ahead: walk on until one is far enough to aim at.
  const stepIdx = reverse ? -1 : 1;
  while (
    targetIdx + stepIdx >= 0 && targetIdx + stepIdx < route.length
    && Math.hypot(route[targetIdx]!.x - x, route[targetIdx]!.y - y) < 150
  ) targetIdx += stepIdx;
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
  readonly disembarkedUids: string[] = [];
  private readonly combatEvents: GroundCombatEvent[] = [];
  private readonly unitCooldowns = new Map<string, number>();
  private readonly routes: GroundWarConfig['routes'];
  private readonly compiledRoutes: Record<'north' | 'south', CompiledRoute>;
  private readonly crossings: Record<'north' | 'south', RouteCrossing[]>;
  /** The crossings whose bridge is down now. */
  private down: Record<'north' | 'south', RouteCrossing[]> = { north: [], south: [] };
  private readonly gapAt = new Map<string, number>();
  /** Deck heights, worked out when a vehicle first needs them; the ground can get finer as map tiles load, so only for a few seconds. */
  private readonly decks = new Map<string, { deck: BridgeDeck; atS: number }>();
  private readonly los: LosTerrain | null;
  private readonly feeders: {
    southBeach: ReadonlyArray<{ x: number; y: number }>;
    reykjavikPort: ReadonlyArray<{ x: number; y: number }>;
  };
  private sovietPace: number;
  private dark: boolean;
  private readonly airWatch: AirWatch;
  private readonly roadPace: (routeId: 'north' | 'south', frac: number) => number;
  /** Wrecks on the road that nobody has pushed off it yet. */
  private readonly roadblocks: Array<{ routeId: 'north' | 'south'; distM: number; clearAtS: number }> = [];
  private readonly wrecksSeen = new Set<string>();
  private readonly sovietBeachQueue: DisembarkQueueItem[];
  private readonly natoPortQueue: DisembarkQueueItem[];
  private natoPortCooldownS = 2.0;
  private hostilitiesOpen: boolean;
  private readonly combatRangeM: number;
  private readonly rng: Rng;
  private nextId = 1;
  private clockS = 0;
  private settleBridgesAtS = 0;
  private combatAccS = 0;

  constructor(cfg: GroundWarConfig) {
    this.zones = cfg.zones.map((z) => ({ ...z }));
    this.routes = cfg.routes;
    this.compiledRoutes = {
      north: compileRoute(cfg.routes.north),
      south: compileRoute(cfg.routes.south),
    };
    this.crossings = {
      north: findCrossings(this.compiledRoutes.north, cfg.bridges ?? []),
      south: findCrossings(this.compiledRoutes.south, cfg.bridges ?? []),
    };
    this.los = cfg.los ?? null;
    this.roadPace = cfg.roadPace ?? (() => 1);
    this.dark = cfg.dark ?? false;
    this.airWatch = new AirWatch(this.los, new Rng(((cfg.seed ?? 1986) ^ 0x41495257) >>> 0 || 1));
    this.sovietPace = cfg.dark ? SOVIET_NIGHT_PACE : 1;
    this.feeders = {
      southBeach: cfg.feeders?.southBeach ? [...cfg.feeders.southBeach] : [],
      reykjavikPort: cfg.feeders?.reykjavikPort ? [...cfg.feeders.reykjavikPort] : [],
    };
    this.sovietBeachQueue = cfg.disembarkQueue?.sovietBeach ? [...cfg.disembarkQueue.sovietBeach] : [];
    this.natoPortQueue = cfg.disembarkQueue?.natoPort ? [...cfg.disembarkQueue.natoPort] : [];
    this.hostilitiesOpen = cfg.hostilitiesOpen;
    this.combatRangeM = cfg.combatRangeM ?? 55_000;
    this.rng = new Rng(((cfg.seed ?? 1986) ^ 0x47574152) >>> 0 || 1);
  }

  private noteDownBridges(ground: ReadonlyArray<GroundTarget>): void {
    if (this.crossings.north.length + this.crossings.south.length === 0) return;
    this.gapAt.clear();
    for (const g of ground) if (g.bridge && g.destroyed) this.gapAt.set(g.uid, g.bridge.gapAtM);
    for (const id of ['north', 'south'] as const) {
      this.down[id] = this.gapAt.size > 0 ? this.crossings[id].filter((c) => this.gapAt.has(c.uid)) : [];
    }
  }

  /**
   * How far a vehicle that cannot swim gets when it wants to go from its place on the road to `toM`: up to the bank of the first dropped bridge
   * in between. One already on the deck when the bridge fell stays there if the hole is in front of it.
   */
  private bankLimit(tr: { routeId: 'north' | 'south'; direction: 1 | -1; distM: number }, toM: number): { distM: number; uid: string } | null {
    let best: { distM: number; uid: string } | null = null;
    for (const c of this.down[tr.routeId]) {
      const along = this.gapAt.get(c.uid)!;
      const gapM = c.forward ? c.startM + along : c.endM - along;
      const stopM = tr.direction === 1 ? c.startM - BRIDGE_BANK_STOP_M : c.endM + BRIDGE_BANK_STOP_M;
      if ((gapM - tr.distM) * tr.direction <= 0 || (toM - stopM) * tr.direction <= 0) continue;
      const distM = (stopM - tr.distM) * tr.direction > 0 ? stopM : tr.distM;
      if (!best || (best.distM - distM) * tr.direction > 0) best = { distM, uid: c.uid };
    }
    return best;
  }

  private onCrossing(routeId: 'north' | 'south', distM: number, marginM: number): RouteCrossing | null {
    return this.crossings[routeId].find((c) => distM > c.startM - marginM && distM < c.endM + marginM) ?? null;
  }

  /** Height of the road over a bridge and its approaches, or null where the road lies on the ground. */
  private bridgeHeight(routeId: 'north' | 'south', distM: number, groundM: number, groundAt: (x: number, y: number) => number): number | null {
    const c = this.onCrossing(routeId, distM, 120);
    if (!c) return null;
    let known = this.decks.get(c.uid);
    if (!known || this.clockS - known.atS > 10) {
      known = { deck: bridgeDeck(c.site, groundAt), atS: this.clockS };
      this.decks.set(c.uid, known);
    }
    const lengthM = bridgeLengthM(c.site);
    const alongM = (c.forward ? distM - c.startM : c.endM - distM) * (lengthM / (c.endM - c.startM));
    return bridgeRoadHeight(known.deck, lengthM, alongM, groundM);
  }

  /** Drain physical unit-vs-unit ground combat kill events accumulated since the last drain. */
  /** Night falls or lifts, or the shooting starts, during the flight. */
  setConditions(dark: boolean, hostilitiesOpen: boolean): void {
    this.dark = dark;
    this.sovietPace = dark ? SOVIET_NIGHT_PACE : 1;
    this.hostilitiesOpen = hostilitiesOpen;
  }

  /** These came ashore out of sight, so no landing craft brings them again. */
  alreadyAshore(uids: ReadonlySet<string>): void {
    for (const q of [this.sovietBeachQueue, this.natoPortQueue]) {
      for (let i = q.length - 1; i >= 0; i--) if (uids.has(q[i]!.uid)) q.splice(i, 1);
    }
  }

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

  private spawnDisembarkedUnit(
    item: DisembarkQueueItem,
    feeder: ReadonlyArray<{ x: number; y: number }>,
    direction: 1 | -1,
    ground: GroundTarget[],
    groundAt: (x: number, y: number) => number,
  ): void {
    if (ground.some((g) => g.uid === item.uid)) return;
    const cr = this.compiledRoutes[item.frontId];
    const startPt = feeder[0] ?? (cr.pts[direction === 1 ? 0 : Math.max(0, cr.pts.length - 1)] ?? { x: 0, y: 0 });
    const nextPt = feeder[1] ?? startPt;
    const dx = nextPt.x - startPt.x;
    const dy = nextPt.y - startPt.y;
    const hdg = Math.hypot(dx, dy) > 1 ? Math.atan2(dx, dy) : (direction === 1 ? -Math.PI / 2 : Math.PI / 2);
    const type = item.hullName ? { ...item.type, name: item.hullName } : item.type;
    const proj = projectOntoRoute(cr, startPt.x, startPt.y, direction);
    const gt: GroundTarget = {
      uid: item.uid,
      type,
      pos: { x: startPt.x, y: startPt.y, z: Math.max(0, groundAt(startPt.x, startPt.y)) },
      headingRad: hdg,
      damage: 0,
      destroyed: false,
      mobile: true,
      frontId: item.frontId,
      formationId: item.formationId,
      moving: true,
      offroad: false,
      roadTrack: {
        routeId: item.frontId,
        direction,
        distM: proj.distM,
        laneOffsetM: 2.2,
        mode: feeder.length >= 2 ? 'disembarking' : 'road-march',
        ...(feeder.length >= 2 ? { feederPts: feeder.map((p) => ({ x: p.x, y: p.y })), feederIdx: 1 } : {}),
      },
    };
    ground.push(gt);
    this.disembarkedUids.push(item.uid);
  }

  /** Step live ground convoy movement, shuttles, underway ship steaming, real unit-vs-unit combat & ambient effects. */
  step(
    dt: number,
    ground: GroundTarget[],
    observerPos: Vec3,
    groundAt: (x: number, y: number) => number,
    /** Aircraft in the air, for the sentries to look out for. */
    sky?: { jets: () => ReadonlyArray<WatchedJet>; air: AtmosphereField | null },
  ): void {
    if (dt <= 0) return;
    this.clockS += dt;
    if (sky && this.hostilitiesOpen) this.airWatch.step(dt, ground, sky.jets, this.dark, sky.air);
    this.noteDownBridges(ground);
    if (this.clockS >= this.settleBridgesAtS) {
      this.settleBridgesAtS = this.clockS + 3;
      for (const g of ground) if (g.bridge && Math.hypot(g.pos.x - observerPos.x, g.pos.y - observerPos.y) < 45_000) settleBridge(g, groundAt);
    }

    // 1. Live Ground Forces, Amphibious Landing Craft Shuttles & Underway Ships
    const liveUids = new Set<string>();
    const natoGround: GroundTarget[] = [];
    const sovietCombatGround: GroundTarget[] = [];
    const supplyConvoys = new Map<string, GroundTarget[]>();

    for (const gt of ground) {
      if (gt.destroyed) continue;
      liveUids.add(gt.uid);
      if (gt.type.kind !== 'ship' && (gt.mobile || gt.roadTrack)) {
        gt.moving = Boolean(gt.scoot?.active);
      }
      const isCombatKind = gt.type.kind === 'armour' || gt.type.kind === 'vehicle' || gt.type.kind === 'spaag' || gt.type.kind === 'sam' || gt.type.kind === 'radar';
      if (isCombatKind && gt.type.faction === 'nato') natoGround.push(gt);
      else if (isCombatKind && gt.type.faction === 'soviet') sovietCombatGround.push(gt);
      if (gt.supplyShuttle && gt.frontId) {
        const list = supplyConvoys.get(gt.supplyShuttle.convoyId) ?? [];
        list.push(gt);
        supplyConvoys.set(gt.supplyShuttle.convoyId, list);
      }
    }

    // Real-time NATO port rollout when queued
    if (this.hostilitiesOpen && this.natoPortQueue.length > 0 && this.feeders.reykjavikPort.length >= 2) {
      this.natoPortCooldownS -= dt;
      if (this.natoPortCooldownS <= 0) {
        const portOrigin = this.feeders.reykjavikPort[0]!;
        if (Math.hypot(observerPos.x - portOrigin.x, observerPos.y - portOrigin.y) <= 95_000) {
          const item = this.natoPortQueue.shift()!;
          this.spawnDisembarkedUnit(item, this.feeders.reykjavikPort, -1, ground, groundAt);
          natoGround.push(ground[ground.length - 1]!);
          liveUids.add(item.uid);
          this.natoPortCooldownS = 18;
        } else {
          this.natoPortCooldownS = 4;
        }
      }
    }

    // Identify any frontline Soviet armour column actively engaged within 3.4 km of live NATO ground defenders (legacy fallback + arty cue)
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

    // Evaluate tactical state transitions (road-march -> deploy-battle -> in-battle -> rejoin-road)
    let unitSlotCounter = 0;
    const roadMarchGroups = new Map<string, GroundTarget[]>();

    for (const gt of ground) {
      if (gt.destroyed) continue;
      const tr = gt.roadTrack;
      if (!tr || gt.scoot?.active || gt.brokenDown) continue;

      if (!gt.supplyShuttle && this.hostilitiesOpen) {
        const opponents = gt.type.faction === 'nato' ? sovietCombatGround : natoGround;
        const prof = GROUND_COMBAT_PROFILES[gt.type.id];
        const isArty = Boolean(prof?.indirect);
        let nearestOpp: GroundTarget | null = null;
        let nearestD = Infinity;
        for (const opp of opponents) {
          if (opp.destroyed) continue;
          const d = Math.hypot(opp.pos.x - gt.pos.x, opp.pos.y - gt.pos.y);
          if (d < nearestD) {
            nearestD = d;
            nearestOpp = opp;
          }
        }

        const engageLimit = isArty && engagedFronts.has(tr.routeId) ? ARTY_ENGAGE_RADIUS_M : COMBAT_HALT_RADIUS_M;
        const rejoinLimit = isArty && engagedFronts.has(tr.routeId) ? ARTY_REJOIN_RADIUS_M : BATTLE_REJOIN_RADIUS_M;

        if ((tr.mode === 'road-march' || tr.mode === 'rejoin-road' || tr.mode === 'evade-air') && nearestOpp && nearestD <= engageLimit) {
          if ((tr.mode !== 'evade-air' || (tr.evadeTimerS ?? 0) <= 0) && !gt.swimming && !this.onCrossing(tr.routeId, tr.distM, 8)) {
            const cr = this.compiledRoutes[tr.routeId];
            const roadPt = projectOntoRoute(cr, gt.pos.x, gt.pos.y, tr.direction);
            const rightX = roadPt.uy;
            const rightY = -roadPt.ux;
            const sideSign = unitSlotCounter % 2 === 0 ? 1 : -1;
            unitSlotCounter++;
            const rp = roleOffroadParams(gt.type.id, isArty);
            const slot = findDryOffroadSlot(
              roadPt.x, roadPt.y, rightX, rightY, -roadPt.ux, -roadPt.uy,
              sideSign, rp.minLat, rp.maxLat, rp.backM, groundAt, this.rng,
            );
            tr.mode = 'deploy-battle';
            tr.offroadX = slot.x;
            tr.offroadY = slot.y;
            gt.offroad = true;
          }
        } else if ((tr.mode === 'deploy-battle' || tr.mode === 'in-battle') && (!nearestOpp || nearestD > rejoinLimit)) {
          tr.mode = 'rejoin-road';
          tr.offroadX = undefined;
          tr.offroadY = undefined;
        }
      }

      if (tr.mode === 'road-march') {
        const key = `${gt.type.faction ?? 'soviet'}:${tr.routeId}:${gt.supplyShuttle ? gt.supplyShuttle.convoyId : 'col'}:${tr.direction}`;
        const arr = roadMarchGroups.get(key) ?? [];
        arr.push(gt);
        roadMarchGroups.set(key, arr);
      }
    }

    // Update rear-area supply shuttle turnaround state before road-march stepping
    const haltedSupplyIds = new Set<string>();
    for (const [convoyId, convoy] of supplyConvoys.entries()) {
      const lead = convoy[0]!;
      const sh = lead.supplyShuttle!;
      const route = lead.frontId === 'north' ? this.routes.north : this.routes.south;
      if (route.length < 2) {
        haltedSupplyIds.add(convoyId);
        continue;
      }
      if (sh.waitRemainingS > 0) {
        for (const u of convoy) {
          u.supplyShuttle!.waitRemainingS = Math.max(0, u.supplyShuttle!.waitRemainingS - dt);
          u.haltedRemainingS = Math.max(u.haltedRemainingS ?? 0, 0.25);
        }
        haltedSupplyIds.add(convoyId);
        continue;
      }
      if (convoy.some((u) => (u.haltedRemainingS ?? 0) > 0)) {
        haltedSupplyIds.add(convoyId);
        continue;
      }
      // Judge the turnaround by distance driven: the lane offset makes a re-projected position fall
      // just short on bends. Whichever truck is in front reaches the end first.
      const totalM = this.compiledRoutes[lead.frontId === 'north' ? 'north' : 'south'].totalM;
      let pct = sh.direction === 1 ? -Infinity : Infinity;
      for (const u of convoy) {
        const uPct = u.roadTrack && totalM > 1e-3
          ? (u.roadTrack.distM / totalM) * 100
          : routeProgressFraction(u.pos.x, u.pos.y, route) * 100;
        pct = sh.direction === 1 ? Math.max(pct, uPct) : Math.min(pct, uPct);
      }
      // A dropped bridge ends the run early: the trucks turn round at the bank and shuttle on what is left of the road.
      const atBank = convoy.some((u) => u.roadTrack && this.bankLimit(u.roadTrack, u.roadTrack.distM + u.roadTrack.direction * 2));
      if (atBank || (sh.direction === 1 && pct >= sh.maxPct - 1e-6) || (sh.direction === -1 && pct <= sh.minPct + 1e-6)) {
        const nextDir: 1 | -1 = sh.direction === 1 ? -1 : 1;
        for (const u of convoy) {
          u.supplyShuttle!.direction = nextDir;
          u.supplyShuttle!.waitRemainingS = 15;
          u.haltedRemainingS = Math.max(u.haltedRemainingS ?? 0, 0.25);
          if (u.roadTrack) u.roadTrack.direction = nextDir;
        }
        haltedSupplyIds.add(convoyId);
      } else {
        for (const u of convoy) {
          if (u.roadTrack && u.roadTrack.direction !== sh.direction) {
            u.roadTrack.direction = sh.direction;
          }
        }
      }
    }

    // A vehicle that is hit on the road blocks it for a while.
    for (let i = this.roadblocks.length - 1; i >= 0; i--) if (this.clockS >= this.roadblocks[i]!.clearAtS) this.roadblocks.splice(i, 1);
    for (const gt of ground) {
      if (!gt.destroyed || !gt.roadTrack || gt.brokenDown || this.wrecksSeen.has(gt.uid)) continue;
      this.wrecksSeen.add(gt.uid);
      if (gt.roadTrack.mode !== 'road-march' || gt.offroad || gt.swimming) continue;
      const clearS = WRECK_CLEAR_S[0] + this.rng.next() * (WRECK_CLEAR_S[1] - WRECK_CLEAR_S[0]);
      this.roadblocks.push({ routeId: gt.roadTrack.routeId, distM: gt.roadTrack.distM, clearAtS: this.clockS + clearS });
    }

    // Step per-vehicle arc-length road marching with strict convoy spacing
    for (const group of roadMarchGroups.values()) {
      const sample = group[0]!;
      if (sample.supplyShuttle && haltedSupplyIds.has(sample.supplyShuttle.convoyId)) continue;
      const tr0 = sample.roadTrack!;
      const cr = this.compiledRoutes[tr0.routeId];
      if (cr.totalM <= 1e-3) continue;

      // Sort front-most vehicle first along direction of travel
      group.sort((a, b) => (b.roadTrack!.distM - a.roadTrack!.distM) * tr0.direction);
      const speedMs = sample.supplyShuttle
        ? SUPPLY_CONVOY_SPEED_MS * this.sovietPace
        : sample.type.faction === 'nato'
          ? NATO_CONVOY_SPEED_MS
          : CONVOY_SPEED_MS * this.sovietPace;

      const spacingM = sample.type.faction === 'nato' ? CONVOY_MIN_SPACING_M : SOVIET_MIN_SPACING_M;

      let leadDistM: number | null = null;
      /** The last vehicle that is on its way: what waits at a dropped bridge does not hold up those that swim past it. */
      let movingLeadM: number | null = null;
      let leadHeldAt: string | undefined;
      const heldAtM: number[] = [];
      for (const gt of group) {
        const swimmer = canSwim(gt.type.id);
        gt.swimming = false;
        if ((gt.haltedRemainingS ?? 0) > 0) {
          leadDistM = gt.roadTrack!.distM;
          movingLeadM = leadDistM;
          leadHeldAt = undefined;
          continue;
        }
        const tr = gt.roadTrack!;
        const water = swimmer
          ? this.down[tr.routeId].find((c) => tr.distM > c.startM - BYPASS_LEAD_M && tr.distM < c.endM + BYPASS_LEAD_M)
          : undefined;
        const afloat = Boolean(water && tr.distM > water.startM && tr.distM < water.endM && (tr.bypassM ?? 0) > BYPASS_M * 0.5);
        const roadMs = gt.type.faction === 'nato' ? speedMs : speedMs * ownPace(gt.uid) * this.roadPace(tr.routeId, tr.distM / cr.totalM);
        const onBridge = this.onCrossing(tr.routeId, tr.distM, 20) !== null;
        let nextDistM = tr.distM + tr.direction * (afloat ? SWIM_SPEED_MS : onBridge ? Math.min(roadMs, ONE_LANE_BRIDGE_MS) : roadMs) * dt;
        const lead: number | null = swimmer ? movingLeadM : leadDistM;
        gt.heldAtBridge = undefined;
        if (gt.supplyShuttle) {
          const minD = (gt.supplyShuttle.minPct / 100) * cr.totalM;
          const maxD = (gt.supplyShuttle.maxPct / 100) * cr.totalM;
          nextDistM = Math.max(minD, Math.min(maxD, nextDistM));
        } else {
          nextDistM = Math.max(0, Math.min(cr.totalM, nextDistM));
        }
        if (lead !== null) {
          const freeM = nextDistM;
          if (tr.direction === 1) {
            nextDistM = Math.min(nextDistM, lead - spacingM);
          } else {
            nextDistM = Math.max(nextDistM, lead + spacingM);
          }
          // Too close behind one that has just come back onto the road: wait, don't back up.
          if ((nextDistM - tr.distM) * tr.direction < 0) nextDistM = tr.distM;
          nextDistM = Math.max(0, Math.min(cr.totalM, nextDistM));
          if (!swimmer && leadHeldAt && nextDistM !== freeM) gt.heldAtBridge = leadHeldAt;
        }
        // Stuck behind a wreck. (Anything already beside it drives on.)
        const block = this.roadblocks.find((b) => b.routeId === tr.routeId && (b.distM - tr.distM) * tr.direction > 0
          && (nextDistM - b.distM) * tr.direction > -WRECK_STOP_M);
        if (block) {
          nextDistM = tr.distM;
          leadDistM = tr.distM;
          movingLeadM = tr.distM;
          leadHeldAt = undefined;
          continue;
        }
        if (!swimmer) {
          const bank = this.bankLimit(tr, nextDistM);
          if (bank) {
            nextDistM = bank.distM;
            gt.heldAtBridge = bank.uid;
          }
          if (gt.heldAtBridge) {
            heldAtM.push(tr.distM);
            if (Math.abs(nextDistM - tr.distM) < 0.01 || (nextDistM - tr.distM) * tr.direction < 0) {
              // Waiting. Standing still keeps the engine smoke and dust off.
              leadDistM = tr.distM;
              leadHeldAt = gt.heldAtBridge;
              continue;
            }
          }
        } else {
          // Move over to pass a queue or to take to the water, and back onto the road beyond.
          const wantM = water || heldAtM.some((h) => Math.abs(h - tr.distM) < BYPASS_LEAD_M) ? BYPASS_M : 0;
          const nowM = tr.bypassM ?? 0;
          const moved = Math.max(-BYPASS_RATE_MS * dt, Math.min(BYPASS_RATE_MS * dt, wantM - nowM));
          tr.bypassM = nowM + moved || undefined;
        }
        const pt = sampleRouteAtDist(cr, nextDistM, tr.direction);
        const rightX = pt.uy;
        const rightY = -pt.ux;
        const besideM = tr.bypassM ?? 0;
        const nx = pt.x + rightX * (tr.laneOffsetM + besideM);
        const ny = pt.y + rightY * (tr.laneOffsetM + besideM);
        let nz = groundAt(nx, ny);
        const onFlatZero = groundAt(gt.pos.x, gt.pos.y) <= 0.2;
        // On a bridge the road is the deck, whatever the ground or water under it.
        const deckZ = besideM < 3 ? this.bridgeHeight(tr.routeId, pt.distM, nz, groundAt) : null;
        if (deckZ !== null) nz = deckZ;
        else if (afloat) {
          gt.swimming = true;
          nz -= SWIM_DRAUGHT_M;
        }
        if (nz > 0.2 || onFlatZero || deckZ !== null || water) {
          tr.distM = pt.distM;
          gt.pos.x = nx;
          gt.pos.y = ny;
          gt.pos.z = afloat ? nz : Math.max(0, nz);
          gt.headingRad = pt.headingRad;
          gt.moving = true;
          gt.offroad = besideM > 3;
        }
        leadDistM = tr.distM;
        leadHeldAt = gt.heldAtBridge;
        if (!gt.heldAtBridge) movingLeadM = tr.distM;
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
            if (sh.leg === 'unloading' && this.sovietBeachQueue.length > 0 && this.feeders.southBeach.length >= 2) {
              const item = this.sovietBeachQueue.shift()!;
              this.spawnDisembarkedUnit(item, this.feeders.southBeach, 1, ground, groundAt);
              sovietCombatGround.push(ground[ground.length - 1]!);
              liveUids.add(item.uid);
            }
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
        const speedMs = gt.speedMs ?? UNDERWAY_SHIP_SPEED_MS;
        const nx = gt.pos.x + Math.sin(gt.headingRad) * speedMs * dt;
        const ny = gt.pos.y + Math.cos(gt.headingRad) * speedMs * dt;
        if (groundAt(nx, ny) <= 0.1) {
          gt.pos.x = nx;
          gt.pos.y = ny;
          gt.pos.z = 0;
        }
        continue;
      }

      if (gt.roadTrack && !gt.scoot?.active && !gt.brokenDown) {
        const tr = gt.roadTrack;
        const cr = this.compiledRoutes[tr.routeId];
        if (tr.mode === 'disembarking') {
          const pts = tr.feederPts ?? [];
          let idx = tr.feederIdx ?? 0;
          // Pass every waypoint already reached, so closely spaced ones cost no driving time.
          while (idx + 1 < pts.length && Math.hypot(pts[idx]!.x - gt.pos.x, pts[idx]!.y - gt.pos.y) <= 18) idx++;
          tr.feederIdx = idx;
          const wp = pts[idx];
          if (!wp) {
            const proj = projectOntoRoute(cr, gt.pos.x, gt.pos.y, tr.direction);
            tr.distM = proj.distM;
            tr.mode = 'road-march';
            tr.feederPts = undefined;
            gt.offroad = false;
          } else {
            const dx = wp.x - gt.pos.x;
            const dy = wp.y - gt.pos.y;
            const rem = Math.hypot(dx, dy);
            if (rem <= 18) {
              const proj = projectOntoRoute(cr, gt.pos.x, gt.pos.y, tr.direction);
              tr.distM = proj.distM;
              tr.mode = 'road-march';
              tr.feederPts = undefined;
              gt.offroad = false;
            } else {
              const step = Math.min(rem, DISEMBARK_SPEED_MS * dt);
              const nx = gt.pos.x + (dx / rem) * step;
              const ny = gt.pos.y + (dy / rem) * step;
              const nz = groundAt(nx, ny);
              gt.pos.x = nx;
              gt.pos.y = ny;
              gt.pos.z = Math.max(0, nz);
              gt.headingRad = Math.atan2(dx, dy);
              gt.moving = true;
              gt.offroad = false;
            }
          }
          continue;
        }

        if (tr.mode === 'evade-air' && tr.offroadX === undefined && (gt.swimming || this.onCrossing(tr.routeId, tr.distM, 8))) {
          // Nowhere to turn off on a bridge or in the river: keep going.
          tr.mode = 'road-march';
          tr.evadeTimerS = undefined;
          continue;
        }

        if (tr.mode === 'evade-air') {
          tr.evadeTimerS = Math.max(0, (tr.evadeTimerS ?? 0) - dt);
          if (tr.offroadX === undefined || tr.offroadY === undefined) {
            const roadPt = projectOntoRoute(cr, gt.pos.x, gt.pos.y, tr.direction);
            const sideSign = unitSlotCounter % 2 === 0 ? 1 : -1;
            unitSlotCounter++;
            // Anti-aircraft vehicles only pull over: they cover the others.
            const cover = isAirDefence(gt.type.id);
            const slot = findDryOffroadSlot(
              roadPt.x, roadPt.y, roadPt.uy, -roadPt.ux, -roadPt.ux, -roadPt.uy,
              sideSign, cover ? 12 : 25, cover ? 16 : 72, 0, groundAt, this.rng,
            );
            tr.offroadX = slot.x;
            tr.offroadY = slot.y;
          }
          const dx = tr.offroadX - gt.pos.x;
          const dy = tr.offroadY - gt.pos.y;
          const rem = Math.hypot(dx, dy);
          if (rem > 8) {
            const step = Math.min(rem, EVADE_SPEED_MS * dt);
            const nx = gt.pos.x + (dx / rem) * step;
            const ny = gt.pos.y + (dy / rem) * step;
            const nz = groundAt(nx, ny);
            const onFlatZero = groundAt(gt.pos.x, gt.pos.y) <= 0.2;
            if (nz > 0.2 || onFlatZero) {
              gt.pos.x = nx;
              gt.pos.y = ny;
              gt.pos.z = Math.max(0, nz);
              gt.headingRad = Math.atan2(dx, dy);
              gt.moving = true;
            }
          }
          gt.offroad = true;
          if ((tr.evadeTimerS ?? 0) <= 0) {
            tr.mode = 'rejoin-road';
            tr.offroadX = undefined;
            tr.offroadY = undefined;
          }
          continue;
        }

        if (tr.mode === 'deploy-battle' && tr.offroadX !== undefined && tr.offroadY !== undefined) {
          const dx = tr.offroadX - gt.pos.x;
          const dy = tr.offroadY - gt.pos.y;
          const rem = Math.hypot(dx, dy);
          gt.offroad = true;
          if (rem <= 10) {
            tr.mode = 'in-battle';
            gt.moving = false;
            const opponents = gt.type.faction === 'nato' ? sovietCombatGround : natoGround;
            let best: GroundTarget | null = null;
            let bestD = Infinity;
            for (const o of opponents) {
              if (o.destroyed) continue;
              const d = Math.hypot(o.pos.x - gt.pos.x, o.pos.y - gt.pos.y);
              if (d < bestD) { bestD = d; best = o; }
            }
            if (best) gt.headingRad = Math.atan2(best.pos.x - gt.pos.x, best.pos.y - gt.pos.y);
          } else {
            const step = Math.min(rem, OFFROAD_DEPLOY_SPEED_MS * dt);
            const nx = gt.pos.x + (dx / rem) * step;
            const ny = gt.pos.y + (dy / rem) * step;
            const nz = groundAt(nx, ny);
            const onFlatZero = groundAt(gt.pos.x, gt.pos.y) <= 0.2;
            if (nz > 0.2 || onFlatZero) {
              gt.pos.x = nx;
              gt.pos.y = ny;
              gt.pos.z = Math.max(0, nz);
              gt.headingRad = Math.atan2(dx, dy);
              gt.moving = true;
            } else {
              tr.mode = 'in-battle';
            }
          }
          continue;
        }

        if (tr.mode === 'in-battle') {
          gt.moving = false;
          gt.offroad = true;
          continue;
        }

        if (tr.mode === 'rejoin-road') {
          let proj = projectOntoRoute(cr, gt.pos.x, gt.pos.y, tr.direction);
          // Come back to the road on the same side of a dropped bridge.
          const bank = canSwim(gt.type.id) ? null : this.bankLimit(tr, proj.distM);
          if (bank) proj = sampleRouteAtDist(cr, bank.distM, tr.direction);
          const goalX = proj.x + proj.uy * tr.laneOffsetM;
          const goalY = proj.y - proj.ux * tr.laneOffsetM;
          const dx = goalX - gt.pos.x;
          const dy = goalY - gt.pos.y;
          const rem = Math.hypot(dx, dy);
          if (rem <= 2 || cr.totalM <= 1e-3) {
            tr.distM = proj.distM;
            tr.mode = 'road-march';
            gt.offroad = false;
            gt.headingRad = proj.headingRad;
          } else {
            const step = Math.min(rem, DISEMBARK_SPEED_MS * dt);
            const nx = gt.pos.x + (dx / rem) * step;
            const ny = gt.pos.y + (dy / rem) * step;
            const nz = groundAt(nx, ny);
            const onFlatZero = groundAt(gt.pos.x, gt.pos.y) <= 0.2;
            if (nz > 0.2 || onFlatZero) {
              gt.pos.x = nx;
              gt.pos.y = ny;
              gt.pos.z = Math.max(0, nz);
              gt.headingRad = Math.atan2(dx, dy);
              gt.moving = true;
              gt.offroad = true;
            } else {
              tr.distM = proj.distM;
              tr.mode = 'road-march';
              gt.offroad = false;
            }
          }
          continue;
        }

        continue;
      }

      // Legacy fallback for synthetic mobile units constructed without roadTrack
      if (gt.mobile && gt.frontId && !gt.supplyShuttle && (gt.haltedRemainingS ?? 0) <= 0 && !gt.scoot?.active && !engagedFronts.has(gt.frontId)) {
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
            gt.moving = true;
          }
        }
      }
    }

    // Legacy fallback for supply shuttles constructed without roadTrack
    for (const convoy of supplyConvoys.values()) {
      if (convoy[0]!.roadTrack) continue;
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
          u.moving = true;
        }
      }
    }

    // (c) Physical unit-vs-unit direct & artillery ground combat at 1 Hz (terrain-LOS gated for direct fire!)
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
          let blockedCandidate: GroundTarget | null = null;
          const minR = prof.minRangeM ?? 0;
          for (const v of targets) {
            if (v.destroyed) continue;
            const d = Math.hypot(v.pos.x - s.pos.x, v.pos.y - s.pos.y);
            if (d < minR || d > bestDist) continue;
            if (this.los && !prof.indirect) {
              const losRes = lineOfSight(
                this.los,
                { x: s.pos.x, y: s.pos.y, z: s.pos.z + 2.4 },
                { x: v.pos.x, y: v.pos.y, z: v.pos.z + 2.2 },
                { k: K_OPTICAL, stepM: 32, marginM: 0.4 },
              );
              if (!losRes.clear) {
                blockedCandidate = blockedCandidate ?? v;
                continue;
              }
            }
            bestDist = d;
            bestTgt = v;
          }
          if (!bestTgt) {
            if (blockedCandidate && s.roadTrack?.mode === 'in-battle') {
              // Maneuver laterally/forward onto dry ground to gain firing line over local ridge
              const dx = blockedCandidate.pos.x - s.pos.x;
              const dy = blockedCandidate.pos.y - s.pos.y;
              const len = Math.max(1, Math.hypot(dx, dy));
              const side = this.rng.chance(0.5) ? 1 : -1;
              const shiftX = (dx / len) * 24 + (-dy / len) * 42 * side;
              const shiftY = (dy / len) * 24 + (dx / len) * 42 * side;
              const cx = s.pos.x + shiftX;
              const cy = s.pos.y + shiftY;
              const acrossRiver = !canSwim(s.type.id) && this.down[s.roadTrack.routeId].length > 0
                && this.bankLimit(s.roadTrack, projectOntoRoute(this.compiledRoutes[s.roadTrack.routeId], cx, cy).distM) !== null;
              if (!acrossRiver && isDryFlatSpot(cx, cy, groundAt, groundAt(s.pos.x, s.pos.y) > 0.25)) {
                s.roadTrack.offroadX = cx;
                s.roadTrack.offroadY = cy;
                s.roadTrack.mode = 'deploy-battle';
              }
            }
            this.unitCooldowns.set(s.uid, 2.0);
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
