import type { Rng } from '../battle/rng';
import { blastKpa, fragmentSpeed, poisson, type WarheadSpec } from './damage';
import type { Vec3 } from '../vec';
import { alongBridgeM, type BridgeState } from './bridges';
import type { RunwayState } from './runwayCuts';
import { canDrive } from './takeCover';

// Things on the ground to bomb (build W1): trucks, tanks, a radar van, a missile launcher, a bunker, a hangar, a runway section, and a bombing
// circle that only measures where a bomb landed. Each is a box with a few numbers for how it dies:
//  - blast: a bomb's overpressure at the target (kilopascals) as a fraction of what destroys it, squared (so a near miss hurts a lot, a far one barely);
//  - fragments: how many of the bomb's steel pieces reach it (they spread over the ground side of the burst and thin out with distance squared),
//    and how many hits destroy it. Armoured things are not hurt by fragments at all.
// A bomb that goes off buried (a delay fuze) is worth more against hard targets and much less against soft ones. These numbers are estimates made
// for the game, not from any weapons-effects manual.

export type GroundKind = 'vehicle' | 'armour' | 'radar' | 'sam' | 'spaag' | 'bunker' | 'hangar' | 'runway' | 'infrastructure' | 'aircraft' | 'ship' | 'bridge' | 'marker';
export type GroundFaction = 'nato' | 'soviet' | 'neutral';
export type GroundKiller = 'player' | 'wingman' | 'allied' | 'soviet';

export interface GroundTargetType {
  id: string;
  name: string;
  kind: GroundKind;
  /** Optional faction tag for campaign spawning and IFF ('nato', 'soviet', 'neutral'). */
  faction?: GroundFaction;
  /** Length along its heading, width, height (m). */
  sizeM: [number, number, number];
  /** Blast overpressure that destroys it by itself (kPa). */
  killKpa: number;
  /** Fragment hits that destroy it, or null if fragments cannot hurt it. */
  fragHitsToKill: number | null;
  /** Area the fragments see (m2). */
  presentedM2: number;
  /** Hard targets gain from a delay fuze; soft ones lose. */
  hard: boolean;
  /** Burns after it is destroyed. */
  burns: boolean;
  /** A marker is never hurt: it only measures where bombs fall. */
  scoring: boolean;
}

export interface RangeEntry { type: string; dx: number; dy: number; headingDeg: number }
export interface RangeLayout {
  id: string;
  name: string;
  /** Map metres (east, north of the middle of Keflavik's runway). */
  centre: { x: number; y: number };
  entries: RangeEntry[];
}

export type GroundTacticalMode =
  | 'disembarking'
  | 'road-march'
  | 'deploy-battle'
  | 'in-battle'
  | 'evade-air'
  | 'rejoin-road';

export interface GroundRoadTrack {
  routeId: string;
  /** +1 = west toward Reykjavík (Soviet), -1 = east from Reykjavík (NATO). */
  direction: 1 | -1;
  /** Arc-length distance in metres along the route polyline (0 = east end, totalLen = Reykjavík). */
  distM: number;
  /** Right-hand-drive lane offset in metres (+2.2 m right of travel direction). */
  laneOffsetM: number;
  mode: GroundTacticalMode;
  /** Validated dry low-slope off-road target coordinates during deploy-battle / in-battle reposition / evade-air. */
  offroadX?: number;
  offroadY?: number;
  /** Extra distance to the right of the lane (m) while it drives past a queue at a dropped bridge or swims beside it. */
  bypassM?: number;
  /** Remaining hold time (seconds) off-road after an airstrike blast before rejoining Route 1. */
  evadeTimerS?: number;
  /** Air attacks it remembers, and for how much longer (s): see takeCover.ts. */
  scares?: number;
  scareMemoryS?: number;
  /** Optional dry-land beach/port feeder waypoints traversed during 'disembarking' before entering Route 1. */
  feederPts?: Array<{ x: number; y: number }>;
  feederIdx?: number;
}

export interface GroundTarget {
  uid: string;
  type: GroundTargetType;
  /** Middle of its base on the ground. */
  pos: Vec3;
  headingRad: number;
  /** 0 untouched, 1 destroyed. */
  damage: number;
  destroyed: boolean;
  /** Speed of a ship under way (m/s), where it differs from a warship's cruise. */
  speedMs?: number;
  /** What an unidentified civilian ship turns out to be, once somebody has had a look at it. */
  trueName?: string;
  /** True for ships anchored inside territorial waters (providing stationary air cover / beachhead offload; hides underway V-wake). */
  anchored?: boolean;
  /** True for mobile ground convoy units that advance along their campaign front route during flight. */
  mobile?: boolean;
  /** Campaign front axis for mobile ground columns (string). */
  frontId?: string;
  /** Source campaign formation ID for accurate live debrief sync. */
  formationId?: string;
  /** True while actively translating along a road or off-road maneuver path (drives visual dust plumes). */
  moving?: boolean;
  /** True when deployed off the road shoulder (battle line, SAM scoot, or airstrike dispersal). */
  offroad?: boolean;
  /** Set on road bridges: which one it is, and where it broke. */
  bridge?: BridgeState;
  /** Set on real runways: where the holes are. `destroyed` then means cut: no strip left that is long enough to use. */
  runway?: RunwayState;
  /** True for a bridge that is the mission's aim point or was picked by the pilot, so that crew and sensors take notice of it. */
  tasked?: boolean;
  /** Uid of the dropped bridge this vehicle is waiting at. */
  heldAtBridge?: string;
  /** Stands by the road with a mechanical fault: it neither drives nor gets in the way. */
  brokenDown?: boolean;
  /** True while afloat beside a dropped bridge. */
  swimming?: boolean;
  /** Per-vehicle arc-length road tracking and tactical off-road maneuver state. */
  roadTrack?: GroundRoadTrack;
  /** Its column is falling back: it does not stop to fight, only shoots as it goes. */
  breakingAway?: boolean;
  /** True when a hit warship is on fire (smoke/flames active in 3D, main radars knocked offline). */
  burning?: boolean;
  /** True when a mission-killed capital ship has broken off combat and is steaming away from Iceland. */
  withdrawing?: boolean;
  /** Remaining seconds a mobile ground unit is halted after a nearby air strike (convoy friction). */
  haltedRemainingS?: number;
  /** Remaining seconds this vehicle is emitting an 81mm Tucha optical/IR smoke screen. */
  smokeRemainingS?: number;
  /** Remaining 81mm Tucha smoke discharger salvos (1 on armored Soviet vehicles, 0 otherwise). */
  smokeCharges?: number;
  /** Slow post-salvo / post-near-miss shoot-and-scoot state for mobile SAM TELARs (SA-8, SA-11, SA-6). */
  scoot?: {
    delayS: number;
    destX: number;
    destY: number;
    active: boolean;
    done: boolean;
  };
  /** Parked QRA aircraft metadata: links an apron ground target to its live QRA scramble flight. */
  qraAircraftId?: string;
  qraAirfieldId?: string;
  qraPairId?: string;
  /** Who dealt the killing blow (separates player/wingman score from Allied/Soviet ground & CAS kills). */
  killedBy?: GroundKiller;
  /** Rear-area logistics shuttle oscillating along a Route 1 front corridor between airhead/beachhead and spearhead. */
  supplyShuttle?: {
    convoyId: string;
    minPct: number;
    maxPct: number;
    direction: 1 | -1; // 1 = west toward spearhead, -1 = east back to airhead/beachhead
    waitRemainingS: number;
  };
  /** Ship-to-shore amphibious landing craft shuttle (Aist LCAC / Ondatra LCM) oscillating between anchored LSTs and beachhead. */
  amphibShuttle?: {
    shipX: number;
    shipY: number;
    beachX: number;
    beachY: number;
    speedMs: number;
    leg: 'to-beach' | 'unloading' | 'to-ship' | 'loading';
    waitRemainingS: number;
  };
}

const KINDS: GroundKind[] = ['vehicle', 'armour', 'radar', 'sam', 'spaag', 'bunker', 'hangar', 'runway', 'infrastructure', 'aircraft', 'ship', 'bridge', 'marker'];
const FACTIONS: GroundFaction[] = ['nato', 'soviet', 'neutral'];

const num = (v: unknown, what: string, where: string, min = -Infinity): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min) throw new Error(`${where}: "${what}" must be a number${min > -Infinity ? ` of at least ${min}` : ''}.`);
  return v;
};

export function parseGroundTypes(raw: unknown, where: string): GroundTargetType[] {
  const list = (raw as { types?: unknown[] } | null)?.types;
  if (!Array.isArray(list) || list.length === 0) throw new Error(`${where}: needs a "types" list.`);
  const out: GroundTargetType[] = [];
  for (const r of list as Array<Record<string, unknown>>) {
    const id = String(r.id ?? '');
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(id)) throw new Error(`${where}: a ground target needs an "id" of lower-case letters, digits and dashes.`);
    const w = `${where}, target "${id}"`;
    const kind = r.kind as GroundKind;
    if (!KINDS.includes(kind)) throw new Error(`${w}: "kind" must be one of ${KINDS.join(', ')}.`);
    const size = r.sizeM as number[] | undefined;
    if (!Array.isArray(size) || size.length !== 3) throw new Error(`${w}: "sizeM" must be [length, width, height].`);
    const faction = r.faction === undefined ? undefined : (r.faction as GroundFaction);
    if (faction !== undefined && !FACTIONS.includes(faction)) throw new Error(`${w}: "faction" must be one of ${FACTIONS.join(', ')}.`);
    out.push({
      id, name: String(r.name ?? id), kind, ...(faction ? { faction } : {}),
      sizeM: [num(size[0], 'sizeM[0]', w, 0.1), num(size[1], 'sizeM[1]', w, 0.1), num(size[2], 'sizeM[2]', w, 0)],
      killKpa: num(r.killKpa, 'killKpa', w, 1),
      fragHitsToKill: r.fragHitsToKill === null || r.fragHitsToKill === undefined ? null : num(r.fragHitsToKill, 'fragHitsToKill', w, 1),
      presentedM2: num(r.presentedM2, 'presentedM2', w, 0),
      hard: r.hard === true,
      burns: r.burns === true,
      scoring: r.scoring === true,
    });
  }
  if (new Set(out.map((t) => t.id)).size !== out.length) throw new Error(`${where}: two ground targets have the same id.`);
  return out;
}

export function parseRange(raw: unknown, types: GroundTargetType[], where: string): RangeLayout {
  const r = raw as { id?: unknown; name?: unknown; centre?: { x?: unknown; y?: unknown }; entries?: unknown[] } | null;
  if (!r || typeof r.id !== 'string') throw new Error(`${where}: needs an "id".`);
  const entries: RangeEntry[] = [];
  for (const e of (r.entries ?? []) as Array<Record<string, unknown>>) {
    const type = String(e.type ?? '');
    if (!types.some((t) => t.id === type)) throw new Error(`${where}: the range lists a "${type}" but there is no ground target of that name.`);
    entries.push({ type, dx: num(e.dx, 'dx', where), dy: num(e.dy, 'dy', where), headingDeg: typeof e.headingDeg === 'number' ? e.headingDeg : 0 });
  }
  if (entries.length === 0) throw new Error(`${where}: the range has no targets.`);
  return { id: r.id, name: String(r.name ?? r.id), centre: { x: num(r.centre?.x, 'centre.x', where), y: num(r.centre?.y, 'centre.y', where) }, entries };
}

/** Put the range's targets on the ground. */
export function buildRange(layout: RangeLayout, types: GroundTargetType[], groundAt: (x: number, y: number) => number): GroundTarget[] {
  return layout.entries.map((e, i) => {
    const type = types.find((t) => t.id === e.type)!;
    const x = layout.centre.x + e.dx;
    const y = layout.centre.y + e.dy;
    return { uid: `${type.id}-${i + 1}`, type, pos: { x, y, z: Math.max(0, groundAt(x, y)) }, headingRad: (e.headingDeg * Math.PI) / 180, damage: 0, destroyed: false };
  });
}

/** A fishing boat or a coaster: it shows on radar like any ship, but nothing on board ever picks it as a target by itself. */
export const isCivilShip = (t: { type: GroundTargetType }): boolean => t.type.kind === 'ship' && t.type.faction === 'neutral';

/** Distance (m) from a map point to the edge of the target's footprint (0 inside), and whether the point is inside. */
export function footprintDistance(t: GroundTarget, x: number, y: number, margin = 0): number {
  // The target's own axes: along its heading (forward) and across it.
  const dx = x - t.pos.x;
  const dy = y - t.pos.y;
  const fx = Math.sin(t.headingRad);
  const fy = Math.cos(t.headingRad);
  const along = Math.abs(dx * fx + dy * fy);
  const across = Math.abs(dx * fy - dy * fx);
  const ex = Math.max(0, along - t.type.sizeM[0] / 2 - margin);
  const ey = Math.max(0, across - t.type.sizeM[1] / 2 - margin);
  return Math.hypot(ex, ey);
}

export const insideFootprint = (t: GroundTarget, x: number, y: number, margin = 0): boolean => footprintDistance(t, x, y, margin) === 0;

/** Ground bursts reflect off the ground, so they are worth more than the same charge in free air (estimated). */
const SURFACE_BURST_FACTOR = 1.8;
/** A buried burst (delay fuze): against hard targets the shock is carried through the ground; against soft ones most of the blast goes into the earth. */
const BURIED_HARD = 2.5;
const BURIED_SOFT = 0.7;
const BURIED_FRAGMENTS = 0.15;
/** Fragments slower than this do nothing useful. */
const MIN_FRAGMENT_SPEED = 400;

export interface GroundBurstResult {
  uid: string;
  name: string;
  /** Distance from the burst to the target's nearest edge (m). */
  r: number;
  kpa: number;
  fragmentHits: number;
  damageAdded: number;
  destroyedNow: boolean;
}

/** What one burst at `burst` does to one target. Mutates the target; the random part (how many fragments hit) comes from `rng`. */
export function burstOnGround(t: GroundTarget, burst: Vec3, w: WarheadSpec, rho: number, rng: Rng, buried: boolean): GroundBurstResult | null {
  if (t.type.scoring || t.destroyed || t.runway) return null; // a runway is only hurt by what goes through it (strike.ts)
  const flat = footprintDistance(t, burst.x, burst.y);
  const r = Math.max(0.5, Math.hypot(flat, Math.max(0, burst.z - t.pos.z - t.type.sizeM[2])));
  const yieldKg = w.explosiveKgTnt * SURFACE_BURST_FACTOR * (buried ? (t.type.hard ? BURIED_HARD : BURIED_SOFT) : 1);
  const kpa = blastKpa(r, yieldKg);
  let damage: number;
  if (t.type.kind === 'ship') {
    // Compartmentalized warship hull damage: prevents a single 140 kg warhead from generating 13,936 kPa across a 270 m hull.
    // SAP delay-fuzed anti-ship missiles (buried=true) penetrate inside the hull (1.35x); surface HE bursts deal 0.85x.
    // killKpa on ship types represents effective kg TNT-equivalent needed to sink the hull outright
    // (Kiev ~4 Sea Eagles, Kirov ~3-4, Slava/Moskva ~2, destroyers 1-2, frigates/amphibs 1).
    const dz = Math.max(0, burst.z - t.pos.z - t.type.sizeM[2]);
    const standOff = Math.hypot(flat, dz);
    const attenuation = 1 / (1 + (standOff / 12) ** 2);
    const sapMult = buried ? 1.35 : 0.85;
    damage = (w.explosiveKgTnt * sapMult * attenuation) / Math.max(40, t.type.killKpa);
  } else if (t.type.kind === 'bridge') {
    // Like a hull: what counts is how much goes off on or in the structure. A few metres off, the blast has air all round it to go into, so
    // near misses in the river do little, and a cluster bomb only peppers the deck.
    const standOff = Math.hypot(flat, Math.max(0, burst.z - t.pos.z - t.type.sizeM[2]));
    const charge = w.submunitions ? 0 : w.explosiveKgTnt * (buried ? 1.35 : 0.85);
    damage = charge / (1 + (standOff / 4) ** 2) / t.type.killKpa;
  } else {
    damage = Math.min(3, (kpa / t.type.killKpa) ** 2);
  }
  // Fragments: spread over the half-sphere above the ground, thinning with distance squared from the burst to the middle of the target.
  const rc = Math.max(1, Math.hypot(t.pos.x - burst.x, t.pos.y - burst.y, t.pos.z + t.type.sizeM[2] / 2 - burst.z));
  let hits = 0;
  if (t.type.fragHitsToKill !== null && fragmentSpeed(w, rc, rho) >= MIN_FRAGMENT_SPEED) {
    const density = (w.fragments.count * (buried ? BURIED_FRAGMENTS : 1)) / (2 * Math.PI * rc * rc);
    hits = poisson(rng, density * t.type.presentedM2);
    damage += hits / t.type.fragHitsToKill;
  }
  if (damage < 0.001) return { uid: t.uid, name: t.type.name, r, kpa, fragmentHits: hits, damageAdded: 0, destroyedNow: false };
  t.damage = Math.min(1, t.damage + damage);
  const destroyedNow = t.damage >= 1;
  if (destroyedNow) {
    t.destroyed = true;
    t.burning = t.type.burns;
    if (t.bridge) t.bridge.gapAtM = alongBridgeM(t.bridge.site, burst);
  } else if (t.type.kind === 'ship' && t.damage >= 0.22) {
    // Even a single Sea Eagle / heavy bomb hit sets a warship on fire and forces capital ships to break off & withdraw!
    t.burning = true;
    t.withdrawing = true;
    t.anchored = false;
  }
  return { uid: t.uid, name: t.type.name, r, kpa, fragmentHits: hits, damageAdded: damage, destroyedNow };
}

/** True if a live Soviet vehicle carries 81mm Tucha optical/IR smoke grenade dischargers. */
export function canDeployTuchaSmoke(t: GroundTarget): boolean {
  if (t.destroyed || t.type.faction === 'nato') return false;
  const k = t.type.kind;
  const id = t.type.id;
  return k === 'armour' || k === 'spaag' || id === 'sa-8-telar' || id === 'sa-11-telar' || id === 'sa-13-telar' || id === 't-80bv' || id === 't-72b' || id === 'bmp-2' || id === 'btr-80' || id === 'btr-60pb';
}

/** True if `target` (or a nearby unit within `radiusM`) is actively screening with Tucha smoke. */
export function isTargetObscuredBySmoke(
  target: GroundTarget,
  ground: ReadonlyArray<GroundTarget>,
  radiusM = 48,
): boolean {
  if (target.destroyed) return false;
  if ((target.smokeRemainingS ?? 0) > 0) return true;
  for (const g of ground) {
    if (g.destroyed || (g.smokeRemainingS ?? 0) <= 0) continue;
    if (Math.hypot(g.pos.x - target.pos.x, g.pos.y - target.pos.y) <= radiusM) return true;
  }
  return false;
}

/** True for mobile tracked/wheeled Soviet SAM TELARs capable of slow shoot-and-scoot relocation. */
export function isMobileSamType(typeId: string): boolean {
  return typeId === 'sa-8-telar' || typeId === 'sa-11-telar' || typeId === 'sa-6-tel';
}

/**
 * Schedule a realistic, slow mobile SAM shoot-and-scoot relocation (`delayS` crew stow lag before moving 260–440 m).
 * Returns true if scheduled.
 */
export function scheduleMobileSamScoot(
  g: GroundTarget,
  ground: ReadonlyArray<GroundTarget>,
  groundAt: (x: number, y: number) => number,
  rng: Rng,
  minDelayS = 18,
  maxDelayS = 32,
): boolean {
  if (!canDrive(g) || !isMobileSamType(g.type.id) || g.scoot) return false;
  const startGround = groundAt(g.pos.x, g.pos.y);
  const requireDryLand = startGround > 0.2;
  const pairedRadar = g.type.id === 'sa-6-tel'
    ? ground.find((r) => !r.destroyed && r.type.id === 'sa-6-radar' && Math.hypot(r.pos.x - g.pos.x, r.pos.y - g.pos.y) < 3500)
    : undefined;
  const baseAng = rng.next() * Math.PI * 2;
  const dist = 260 + rng.next() * 180;
  for (let attempt = 0; attempt < 8; attempt++) {
    const ang = baseAng + (attempt * Math.PI) / 4;
    const dx = g.pos.x + Math.sin(ang) * dist;
    const dy = g.pos.y + Math.cos(ang) * dist;
    if (requireDryLand && groundAt(dx, dy) <= 0.25) continue;
    if (pairedRadar && Math.hypot(dx - pairedRadar.pos.x, dy - pairedRadar.pos.y) > 3200) continue;
    g.scoot = {
      delayS: minDelayS + rng.next() * Math.max(0, maxDelayS - minDelayS),
      destX: dx,
      destY: dy,
      active: false,
      done: false,
    };
    return true;
  }
  return false;
}
