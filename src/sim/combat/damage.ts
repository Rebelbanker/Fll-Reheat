import type { Vec3Tuple } from '../aircraft';
import type { Rng } from '../battle/rng';
import { clamp, length, normalize, scale, sub, type Vec3 } from '../vec';

// Damage by part, Strike Fighters 2 style (claude/WEAPONS-PLAN.md sections 5.7 and 6). An object is a list of parts, each a box in its own
// body axes (forward, right, down metres). A warhead going off nearby does two things to every part:
//  - fragments: a belt of steel pieces flies out square to the warhead's axis; the number that hit a part grows with how big the part looks
//    from the burst and falls with distance squared; each does damage by its kinetic energy (slowed by the air on the way);
//  - blast: the pressure wave, strong only close in (it scales with distance over the cube root of the explosive mass).
// Each fragment is a ray: it hits the first part in its way, leaves some of its energy there and carries the rest on to what is behind
// (so nothing is counted twice and outer parts shield inner ones). Rod warheads also cut what their expanding ring reaches.
// A wrecked fuselage or cockpit breaks the aircraft up only if the blow was far more than enough; otherwise it is "crippled": it flies on
// for a minute or a few, time to eject, and is then lost. These rules are the same for every aircraft, the player's included.
// Damage is in "points"; a part is destroyed when its points run out, and what that does is in its data (onDestroyed).
// Pure and deterministic: the random part (how many fragments actually hit) comes from the seeded generator.

export type PartKind = 'structure' | 'engine' | 'fuel' | 'crew' | 'control' | 'sensor' | 'hydraulic' | 'avionics';
export type OnDestroyed = 'kill' | 'engine-out' | 'fire' | 'none';

/**
 * What a part carries for the flight (build D1). While the part is damaged it does that job less well (see `capability`); when it is
 * destroyed it does not do it at all. `side` is -1 for the left wing and +1 for the right; `share` is this part's weight among the parts
 * that carry the same job on the same side (the shares are relative, they need not add up to 1).
 */
export type EffectKind = 'lift' | 'pitch' | 'roll' | 'yaw' | 'thrust' | 'leak' | 'hydraulics' | 'avionics';
export interface PartEffect {
  kind: EffectKind;
  side?: -1 | 1;
  share?: number;
  /** leak: fuel lost per second when the part is destroyed (less when only damaged), kg/s. */
  leakKgS?: number;
  /** lift: extra drag area when the panel is gone, square metres. */
  dragM2?: number;
}

export interface DamagePart {
  id: string;
  name: string;
  kind: PartKind;
  /** What this part does for the flight, if anything (build D1). */
  effects?: PartEffect[];
  /** Chance a hit by an incendiary round starts a fire in this part (fuel and engines). */
  burnChanceOnHit?: number;
  /** Two opposite corners, [forward, right, down] metres. */
  box: [Vec3Tuple, Vec3Tuple];
  structuralFactor?: number;
  hp?: number;
  armourMm?: number;
  onDestroyed: OnDestroyed;
  fireChance?: number;
  engine?: number;
}

export interface DamageSpec {
  pointsPerM3: number;
  parts: DamagePart[];
  minEnginesRunning?: number;
  fireExplodeChancePerS?: number;
  /** Hit points a burning part loses each second (build D1); a part burnt through is destroyed. Absent: fires only risk the whole object. */
  burnPointsPerS?: number;
}

export interface WarheadSpec {
  totalMassKg: number;
  explosiveKgTnt: number;
  fragments: { count: number; massG: number; speedMs: number };
  sprayHalfAngleDeg?: number;
  /** Bomblets the charge is split over: enough of them for a road full of trucks, none of them enough for a bridge. */
  submunitions?: number;
  /** 'expanding-rod' warheads also cut structure inside their ring; anything else is fragments and blast. */
  type?: string;
  /** Goes off inside the airframe after striking it. */
  internal?: boolean;
}

export interface PartState {
  hp: number;
  maxHp: number;
  destroyed: boolean;
  burning: boolean;
}

export type SurfaceMarkKind = 'bullet' | 'autocannon' | 'shrapnel' | 'blast';

export interface SurfaceDamageMark {
  id: number;
  time: number;
  partId: string;
  /** Body-frame impact/entry position [fwd, right, down] (m from CG). */
  localPos: Vec3;
  /** Body-frame incoming projectile / blast travel unit vector. */
  localDir: Vec3;
  kind: SurfaceMarkKind;
  caliberMm: number;
  radiusM: number;
  seed: number;
}

export const MAX_SURFACE_MARKS = 96;

export interface DamageState {
  parts: Record<string, PartState>;
  enginesOut: number[];
  destroyed: boolean;
  cause: string | null;
  /** Exterior surface impact marks (bullet holes, autocannon punctures, shrapnel, blast scorches). Capped at MAX_SURFACE_MARKS. */
  marks?: SurfaceDamageMark[];
  /** Weapon stations (e.g. 'pylon-lo', 'tip-l', 'bay-1') knocked inoperable by hits or host-wing damage. */
  inopStations?: string[];
  /** True if internal bomb bay doors/actuators are jammed at their current position. */
  bayJammed?: boolean;
  /** True if internal/pod cannon is damaged and inoperable. */
  gunInop?: boolean;
  /** True if fire-control/weapon bus is knocked out (severe avionics/radome damage). */
  fireControlInop?: boolean;
  /** Remaining cockpit halon fire-extinguisher bottle charges (default 2). */
  extinguisherCharges?: number;
  /** Mortally damaged but still in one piece: seconds left before it is lost, and why. Time to eject. */
  crippled?: { leftS: number; cause: string } | null;
  /** The hardest pressure wave that reached the cockpit, kPa: it can kill a crew the fragments missed. */
  crewShockKpa?: number;
  /** How long a fire has burnt with no one fighting it (AI crews fire their bottles after a few seconds). */
  fireUnfoughtS?: number;
}

/** What one burst did to one part. */
export interface PartHit {
  partId: string;
  name: string;
  fragments: number;
  points: number;
  destroyedNow: boolean;
  fireNow: boolean;
}

export interface BurstResult {
  hits: PartHit[];
  killedNow: boolean;
  /** This burst left it mortally damaged but still in one piece. */
  crippledNow?: boolean;
  cause: string | null;
}

/** Damage points per kilojoule of fragment energy (the unit is chosen so one point is about one kilojoule). */
export const FRAG_POINTS_PER_KJ = 1;
/** Blast overpressure (kPa) that starts to damage a part with structural factor 1, and that destroys it outright (estimated). */
export const BLAST_START_KPA = 35;
export const BLAST_DESTROY_KPA = 350;
/** A blast damages a patch about this big; a part larger than that only loses that share of its points to one blast (estimated). */
export const BLAST_PATCH_M2 = 20;
/** Most damage points the blast of one kilogram of TNT can do to one part (a small charge in contact wrecks a patch, not an airframe). Estimated. */
export const BLAST_POINTS_PER_KG = 40;
/** A hit-to-kill missile's warhead that goes off inside the airframe (Rapier): points per kg of TNT on the part struck, half within reach. Estimated. */
export const INTERNAL_POINTS_PER_KG = 800;
export const INTERNAL_REACH_M = 1.5;
/** A wrecked 'kill' part breaks the aircraft up at once only if the blow went this far beyond what it could take, as a share of its points. Estimated. */
export const BREAKUP_OVERKILL = 0.75;
/** A wing is gone for flying purposes once this share of its lift is destroyed. Estimated. */
export const WING_GONE_SHARE = 0.7;
/** A crippled aircraft is lost after between this many and that many seconds. Estimated. */
export const CRIPPLED_MIN_S = 45;
export const CRIPPLED_MAX_S = 240;
/** Rod warhead: ring radius is this times the cube root of the warhead mass (kg), and it does this many points per kg to structure it cuts. Estimated. */
export const ROD_RADIUS_PER_CBRT_KG = 2.0;
export const ROD_POINTS_PER_KG = 14;
/** Share of a fragment's remaining energy left in a part it passes through, and damage points per kJ left there. Estimated. */
const FRAG_ABSORB: Record<PartKind, number> = { structure: 0.2, control: 0.2, sensor: 0.4, crew: 0.35, fuel: 0.45, engine: 0.7, hydraulic: 0.3, avionics: 0.4 };
const FRAG_EFFECT: Record<PartKind, number> = { structure: 0.6, control: 0.8, sensor: 1, crew: 0.5, fuel: 0.5, engine: 0.6, hydraulic: 1, avionics: 0.8 };
/** A warhead touching the skin sends only about this share of its fragments into the aircraft. */
const CONTACT_FRACTION = 0.45;
/** Steel fragment drag coefficient, and kilojoules needed per millimetre of steel armour to get through (estimated). */
const FRAG_CD = 1.0;
const ARMOUR_KJ_PER_MM = 0.8;
const STEEL_KG_M3 = 7850;

const boxCentre = (b: [Vec3Tuple, Vec3Tuple]): Vec3 => ({ x: (b[0][0] + b[1][0]) / 2, y: (b[0][1] + b[1][1]) / 2, z: (b[0][2] + b[1][2]) / 2 });
const boxSize = (b: [Vec3Tuple, Vec3Tuple]): Vec3 => ({ x: Math.abs(b[1][0] - b[0][0]), y: Math.abs(b[1][1] - b[0][1]), z: Math.abs(b[1][2] - b[0][2]) });

/** Distance from a point to a box (0 inside). */
export function boxDistance(b: [Vec3Tuple, Vec3Tuple], p: Vec3): number {
  const d = (v: number, a: number, c: number) => Math.max(Math.min(a, c) - v, 0, v - Math.max(a, c));
  return Math.hypot(d(p.x, b[0][0], b[1][0]), d(p.y, b[0][1], b[1][1]), d(p.z, b[0][2], b[1][2]));
}

/** Area of a box seen from direction `d` (unit): the three face areas weighted by how squarely each faces it. */
export function boxPresentedArea(b: [Vec3Tuple, Vec3Tuple], d: Vec3): number {
  const s = boxSize(b);
  return Math.abs(d.x) * s.y * s.z + Math.abs(d.y) * s.x * s.z + Math.abs(d.z) * s.x * s.y;
}

/**
 * Hit points: a system's own figure, or for structure its box volume x points per cubic metre x structural factor. A thin box (a wing) counts
 * as at least 1 m thick, so a wing is not made of paper just because its damage box is flat.
 */
export function partMaxHp(spec: DamageSpec, p: DamagePart): number {
  if (p.hp !== undefined) return p.hp;
  const s = boxSize(p.box);
  const volume = Math.max(s.x * s.y * s.z, Math.max(s.x * s.y, s.x * s.z, s.y * s.z) * 1.0);
  return Math.max(1, volume * spec.pointsPerM3 * (p.structuralFactor ?? 1));
}

export function newDamageState(spec: DamageSpec): DamageState {
  const parts: Record<string, PartState> = {};
  for (const p of spec.parts) {
    const hp = partMaxHp(spec, p);
    parts[p.id] = { hp, maxHp: hp, destroyed: false, burning: false };
  }
  return {
    parts,
    enginesOut: [],
    destroyed: false,
    cause: null,
    marks: [],
    inopStations: [],
    bayJammed: false,
    gunInop: false,
    fireControlInop: false,
    extinguisherCharges: 2,
    crippled: null,
    fireUnfoughtS: 0,
  };
}

/** Discharge one halon fire-extinguisher bottle to put out active engine or fuel fires on an aircraft. */
export function extinguishFires(st: DamageState): { ok: boolean; extinguished: string[]; chargesLeft: number; message: string } {
  const charges = st.extinguisherCharges ?? 2;
  const burningIds = Object.entries(st.parts).filter(([, p]) => p.burning).map(([id]) => id);
  if (burningIds.length === 0) {
    return { ok: false, extinguished: [], chargesLeft: charges, message: `Fire bottles ready (${charges} left) — no active fire` };
  }
  if (charges <= 0) {
    return { ok: false, extinguished: [], chargesLeft: 0, message: 'FIRE EXTINGUISHER DEPLETED — no halon bottles remaining!' };
  }
  for (const id of burningIds) {
    const p = st.parts[id];
    if (p) p.burning = false;
  }
  const left = charges - 1;
  st.extinguisherCharges = left;
  return {
    ok: true,
    extinguished: burningIds,
    chargesLeft: left,
    message: `HALON DISCHARGED — fire extinguished (${left} ${left === 1 ? 'bottle' : 'bottles'} remaining)`,
  };
}

/** Side-on blast overpressure, kPa, at `r` metres from `w` kg of TNT (Mills' fit to the standard curves; held at Z = 0.5 close in). */
export function blastKpa(r: number, w: number): number {
  if (w <= 0) return 0;
  const z = Math.max(r / Math.cbrt(w), 0.5);
  return Math.max(0, 1772 / (z * z * z) - 114 / (z * z) + 108 / z);
}

/** Fragment speed after flying `r` metres through air of density `rho` (it slows exponentially). */
export function fragmentSpeed(w: WarheadSpec, r: number, rho: number): number {
  const m = w.fragments.massG / 1000;
  if (m <= 0) return 0;
  const side = Math.cbrt(m / STEEL_KG_M3);
  const area = 1.2 * side * side;
  const decay = (rho * FRAG_CD * area) / (2 * m);
  return w.fragments.speedMs * Math.exp(-decay * r);
}

/** Poisson-distributed count with mean `lambda` from the seeded generator (normal approximation for big means). */
export function poisson(rng: Rng, lambda: number): number {
  if (lambda <= 0) return 0;
  if (lambda > 30) return Math.max(0, Math.round(lambda + Math.sqrt(lambda) * rng.normal()));
  const l = Math.exp(-lambda);
  let k = 0;
  let p = 1;
  do {
    k++;
    p *= rng.next();
  } while (p > l);
  return k - 1;
}

/**
 * Expected number of fragments that reach a part: the warhead's fragments are spread evenly over a belt `h` either side of square to its axis;
 * the part takes the share of the belt its own outline covers, seen from the burst.
 */
export function expectedFragments(w: WarheadSpec, part: DamagePart, burst: Vec3, axis: Vec3, relSpeedMs = 0): number {
  if (boxDistance(part.box, burst) <= 0.05) return w.fragments.count * 0.45;
  const c = boxCentre(part.box);
  const d = { x: c.x - burst.x, y: c.y - burst.y, z: c.z - burst.z };
  const rc = Math.hypot(d.x, d.y, d.z);
  const h = ((w.sprayHalfAngleDeg ?? 20) * Math.PI) / 180;
  const beltSr = 4 * Math.PI * Math.sin(h);
  if (rc < 1e-6) return w.fragments.count * 0.5;
  const u = { x: d.x / rc, y: d.y / rc, z: d.z / rc };
  const area = boxPresentedArea(part.box, u);
  const solid = Math.min(2 * Math.PI, area / (rc * rc));
  // How much of the part's outline lies inside the belt: treat the outline as a disc of angular radius `ar` and the belt as a band.
  const ar = Math.min(Math.PI / 2, Math.atan(Math.sqrt(area / Math.PI) / rc));
  const an = Math.hypot(axis.x, axis.y, axis.z) || 1;
  const elev = Math.asin(clamp((u.x * axis.x + u.y * axis.y + u.z * axis.z) / an, -1, 1)); // 0 = square to the axis
  // The warhead's own speed past the target tips the belt forwards (fragments keep the missile's speed as well as their own).
  const lean = Math.atan2(Math.max(0, relSpeedMs), w.fragments.speedMs);
  const lo = Math.max(elev - ar, lean - h);
  const hi = Math.min(elev + ar, lean + h);
  const inBelt = hi > lo ? (hi - lo) / Math.max(2 * ar, 1e-9) : 0;
  return Math.min(w.fragments.count, (w.fragments.count * solid * inBelt) / beltSr);
}

/** Mortally damaged: still flying, lost in a while. A second mortal blow while already crippled finishes it. */
function cripple(st: DamageState, cause: string, rng: Rng): void {
  if (st.destroyed) return;
  if (st.crippled) {
    st.destroyed = true;
    st.cause = cause;
    return;
  }
  st.crippled = { leftS: CRIPPLED_MIN_S + rng.next() * (CRIPPLED_MAX_S - CRIPPLED_MIN_S), cause };
}

/** A tail with no pitch control left, or a wing mostly gone, cannot be flown: it is lost at once. */
function lossOfControl(spec: DamageSpec, st: DamageState): string | null {
  let pitchParts = 0;
  let pitchGone = 0;
  const lift = new Map<number, { all: number; gone: number }>();
  for (const p of spec.parts) {
    const gone = !!st.parts[p.id]?.destroyed;
    for (const e of p.effects ?? []) {
      if (e.kind === 'pitch') {
        pitchParts++;
        if (gone) pitchGone++;
      } else if (e.kind === 'lift' && e.side !== undefined) {
        const l = lift.get(e.side) ?? { all: 0, gone: 0 };
        l.all += e.share ?? 1;
        if (gone) l.gone += e.share ?? 1;
        lift.set(e.side, l);
      }
    }
  }
  if (pitchParts > 0 && pitchGone === pitchParts) return 'tail control surfaces shot away';
  for (const l of lift.values()) if (l.all > 0 && l.gone / l.all >= WING_GONE_SHARE) return 'wing torn off';
  return null;
}

function destroyPart(spec: DamageSpec, st: DamageState, p: DamagePart, rng: Rng): { fire: boolean } {
  const ps = st.parts[p.id]!;
  const overkill = Math.max(0, -ps.hp) / Math.max(ps.maxHp, 1e-9);
  ps.destroyed = true;
  ps.hp = 0;
  let fire = false;
  if (p.fireChance && rng.chance(p.fireChance)) {
    ps.burning = true;
    fire = true;
  }
  if (p.onDestroyed === 'kill' && !st.destroyed) {
    // A dead crew, or a blow far beyond what the part could take, ends it now. Otherwise the aircraft is crippled.
    if (p.kind === 'crew' || overkill >= BREAKUP_OVERKILL) {
      st.destroyed = true;
      st.cause = `${p.name} destroyed`;
    } else {
      cripple(st, `${p.name} wrecked`, rng);
    }
  }
  if (p.onDestroyed === 'engine-out' && p.engine !== undefined && !st.enginesOut.includes(p.engine)) {
    st.enginesOut.push(p.engine);
    const engines = spec.parts.filter((q) => q.kind === 'engine').length;
    if (spec.minEnginesRunning !== undefined && engines - st.enginesOut.length < spec.minEnginesRunning && !st.destroyed) {
      st.destroyed = true;
      st.cause = 'too many engines lost to stay up';
    }
  }
  const lost = lossOfControl(spec, st);
  if (lost && !st.destroyed) {
    st.destroyed = true;
    st.cause = lost;
  }
  return { fire };
}

/** Distance along a ray from `o` in unit direction `d` to where it enters a box (0 if it starts inside), or -1 if it misses. */
function rayBox(b: [Vec3Tuple, Vec3Tuple], o: Vec3, d: Vec3): number {
  let t0 = 0;
  let t1 = Infinity;
  const axes: Array<[number, number, number, number]> = [[o.x, d.x, b[0][0], b[1][0]], [o.y, d.y, b[0][1], b[1][1]], [o.z, d.z, b[0][2], b[1][2]]];
  for (const [p, v, a, c] of axes) {
    const lo = Math.min(a, c);
    const hi = Math.max(a, c);
    if (Math.abs(v) < 1e-9) {
      if (p < lo || p > hi) return -1;
      continue;
    }
    let n = (lo - p) / v;
    let f = (hi - p) / v;
    if (n > f) [n, f] = [f, n];
    if (n > t0) t0 = n;
    if (f < t1) t1 = f;
    if (t0 > t1) return -1;
  }
  return t0;
}

interface FragTally {
  count: number;
  points: number;
}

/**
 * Throw the warhead's fragments as rays spread over its belt (an even spiral with a random start, so the same seed gives the same burst)
 * and add up what each part takes.
 */
function castFragments(spec: DamageSpec, st: DamageState, w: WarheadSpec, burst: Vec3, axis: Vec3, rho: number, rng: Rng, relSpeedMs: number): Map<string, FragTally> {
  const out = new Map<string, FragTally>();
  const count = Math.round(w.fragments.count);
  const fragKg = w.fragments.massG / 1000;
  if (count <= 0 || fragKg <= 0 || w.fragments.speedMs <= 0) return out;
  const an = Math.hypot(axis.x, axis.y, axis.z) || 1;
  const a = { x: axis.x / an, y: axis.y / an, z: axis.z / an };
  const ref = Math.abs(a.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
  let e1 = { x: a.y * ref.z - a.z * ref.y, y: a.z * ref.x - a.x * ref.z, z: a.x * ref.y - a.y * ref.x };
  const l1 = Math.hypot(e1.x, e1.y, e1.z) || 1;
  e1 = { x: e1.x / l1, y: e1.y / l1, z: e1.z / l1 };
  const e2 = { x: a.y * e1.z - a.z * e1.y, y: a.z * e1.x - a.x * e1.z, z: a.x * e1.y - a.y * e1.x };
  const h = ((w.sprayHalfAngleDeg ?? 20) * Math.PI) / 180;
  const lean = Math.atan2(Math.max(0, relSpeedMs), w.fragments.speedMs);
  const sLo = Math.sin(clamp(lean - h, -Math.PI / 2, Math.PI / 2));
  const sHi = Math.sin(clamp(lean + h, -Math.PI / 2, Math.PI / 2));
  const phase = rng.next() * Math.PI * 2;
  const offset = rng.next();
  const contact = spec.parts.some((p) => !st.parts[p.id]?.destroyed && boxDistance(p.box, burst) <= 0.05);
  const used = contact ? Math.round(count * CONTACT_FRACTION) : count;
  const golden = Math.PI * (3 - Math.sqrt(5));
  const hitList: Array<{ p: DamagePart; t: number }> = [];
  for (let i = 0; i < used; i++) {
    const s = sLo + (sHi - sLo) * (((i + offset) * 0.7548776662466927) % 1);
    const c = Math.sqrt(Math.max(0, 1 - s * s));
    const phi = phase + i * golden;
    const cp = Math.cos(phi) * c;
    const sp = Math.sin(phi) * c;
    let d = { x: s * a.x + cp * e1.x + sp * e2.x, y: s * a.y + cp * e1.y + sp * e2.y, z: s * a.z + cp * e1.z + sp * e2.z };
    hitList.length = 0;
    for (const p of spec.parts) {
      if (st.parts[p.id]?.destroyed) continue;
      const t = rayBox(p.box, burst, d);
      if (t >= 0) hitList.push({ p, t });
    }
    // In contact, the fragments that go into the aircraft are the ones that were aimed into it: turn a miss round.
    if (contact && hitList.length === 0) {
      d = { x: -d.x, y: -d.y, z: -d.z };
      for (const p of spec.parts) {
        if (st.parts[p.id]?.destroyed) continue;
        const t = rayBox(p.box, burst, d);
        if (t >= 0) hitList.push({ p, t });
      }
    }
    if (hitList.length === 0) continue;
    hitList.sort((m, n) => m.t - n.t);
    const v0 = fragmentSpeed(w, Math.max(hitList[0]!.t, 0.3), rho);
    const v = Math.hypot(v0, relSpeedMs * (v0 / w.fragments.speedMs));
    let kj = (0.5 * fragKg * v * v) / 1000;
    for (const { p } of hitList) {
      kj -= (p.armourMm ?? 0) * ARMOUR_KJ_PER_MM;
      if (kj <= 0.05) break;
      const left = kj * FRAG_ABSORB[p.kind];
      const tally = out.get(p.id) ?? { count: 0, points: 0 };
      tally.count++;
      tally.points += left * FRAG_EFFECT[p.kind] * FRAG_POINTS_PER_KJ;
      out.set(p.id, tally);
      kj -= left;
    }
  }
  return out;
}

/** True if the ring of a rod warhead (square to its axis through the burst) passes through the box within `radius`. */
function rodCuts(b: [Vec3Tuple, Vec3Tuple], burst: Vec3, axis: Vec3, radius: number): boolean {
  if (boxDistance(b, burst) > radius) return false;
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < 8; i++) {
    const c = { x: b[i & 1 ? 1 : 0][0] - burst.x, y: b[i & 2 ? 1 : 0][1] - burst.y, z: b[i & 4 ? 1 : 0][2] - burst.z };
    const along = c.x * axis.x + c.y * axis.y + c.z * axis.z;
    lo = Math.min(lo, along);
    hi = Math.max(hi, along);
  }
  return lo <= 0.3 && hi >= -0.3;
}

/**
 * A warhead goes off at `burst` (the target's body axes) with its axis along `axis` (body axes, unit), in air of density `rho`.
 * `contactPartId` is the part it struck, for a direct hit. `relSpeedMs` is how fast the warhead was moving past the target along `axis`: it tips
 * the fragment belt forwards and adds to the fragments' speed. Mutates the damage state and says what happened to each part it reached.
 */
export function applyBurst(
  spec: DamageSpec, st: DamageState, w: WarheadSpec, burst: Vec3, axis: Vec3, rho: number, rng: Rng, contactPartId: string | null = null, relSpeedMs = 0,
): BurstResult {
  const wasDestroyed = st.destroyed;
  const wasCrippled = !!st.crippled;
  const hits: PartHit[] = [];
  // A warhead that struck a part is touching it, whatever rounding the fuze left.
  const struck = contactPartId ? spec.parts.find((p) => p.id === contactPartId) : undefined;
  const at = struck ? closestPointOnBox(struck.box, burst) : burst;
  const frags = castFragments(spec, st, w, at, axis, rho, rng, relSpeedMs);
  const al = Math.hypot(axis.x, axis.y, axis.z) || 1;
  const unitAxis = { x: axis.x / al, y: axis.y / al, z: axis.z / al };
  const rodRadius = w.type === 'expanding-rod' || w.type === 'continuous-rod' ? ROD_RADIUS_PER_CBRT_KG * Math.cbrt(w.totalMassKg) : 0;
  for (const p of spec.parts) {
    const ps = st.parts[p.id]!;
    if (ps.destroyed) continue;
    const r = contactPartId === p.id ? 0.3 : Math.max(boxDistance(p.box, at), 0.3);
    const tally = frags.get(p.id);
    // Blast.
    const sf = p.hp !== undefined ? 1 : p.structuralFactor ?? 1;
    const kpa = blastKpa(r, w.explosiveKgTnt);
    if (p.kind === 'crew') st.crewShockKpa = Math.max(st.crewShockKpa ?? 0, kpa);
    const severity = clamp((kpa - BLAST_START_KPA * sf) / ((BLAST_DESTROY_KPA - BLAST_START_KPA) * sf), 0, 1);
    const c = boxCentre(p.box);
    const toPart = { x: c.x - at.x, y: c.y - at.y, z: c.z - at.z };
    const tl = Math.hypot(toPart.x, toPart.y, toPart.z) || 1;
    const area = boxPresentedArea(p.box, { x: toPart.x / tl, y: toPart.y / tl, z: toPart.z / tl });
    const blastPoints = Math.min(ps.maxHp * severity * Math.min(1, BLAST_PATCH_M2 / Math.max(area, 1e-6)), BLAST_POINTS_PER_KG * w.explosiveKgTnt);
    let rodPoints = 0;
    if (rodRadius > 0 && rodCuts(p.box, at, unitAxis, rodRadius)) {
      rodPoints = ROD_POINTS_PER_KG * w.totalMassKg * (p.kind === 'structure' || p.kind === 'control' ? 1 : 0.4);
    }
    let insidePoints = 0;
    if (w.internal && struck) {
      const full = INTERNAL_POINTS_PER_KG * w.explosiveKgTnt;
      insidePoints = p.id === struck.id ? full : boxDistance(p.box, at) <= INTERNAL_REACH_M ? full / 2 : 0;
    }
    const points = (tally?.points ?? 0) + blastPoints + rodPoints + insidePoints;
    if (points <= 0.5) continue;
    ps.hp -= points;
    let destroyedNow = false;
    let fireNow = false;
    if (ps.hp <= 0) {
      destroyedNow = true;
      fireNow = destroyPart(spec, st, p, rng).fire;
    } else if (p.burnChanceOnHit && !ps.burning && rng.chance(p.burnChanceOnHit * clamp((2 * points) / ps.maxHp, 0, 1))) {
      ps.burning = true;
      fireNow = true;
    }
    hits.push({ partId: p.id, name: p.name, fragments: tally?.count ?? 0, points, destroyedNow, fireNow });
  }
  hits.sort((a, b) => b.points - a.points);
  const killedNow = st.destroyed && !wasDestroyed;
  const crippledNow = !st.destroyed && !!st.crippled && !wasCrippled;
  return { hits, killedNow, crippledNow, cause: killedNow ? st.cause : crippledNow ? st.crippled!.cause : null };
}

/** AI crews fire an extinguisher bottle after this long, and each bottle puts the fire out this often. Estimated. */
export const AI_EXTINGUISH_DELAY_S = 6;
export const AI_EXTINGUISH_CHANCE = 0.7;

/** Fires burn on: each second there is a chance one reaches a tank and the object is lost. Returns true if it was destroyed this step. */
export function stepFires(spec: DamageSpec, st: DamageState, dt: number, rng: Rng, autoExtinguish = false): boolean {
  if (st.destroyed) return false;
  if (st.crippled) {
    st.crippled.leftS -= dt;
    if (st.crippled.leftS <= 0) {
      st.destroyed = true;
      st.cause = st.crippled.cause;
      return true;
    }
  }
  const burning = spec.parts.filter((p) => st.parts[p.id]?.burning);
  if (burning.length === 0) {
    st.fireUnfoughtS = 0;
    return false;
  }
  if (autoExtinguish && (st.extinguisherCharges ?? 2) > 0) {
    st.fireUnfoughtS = (st.fireUnfoughtS ?? 0) + dt;
    if (st.fireUnfoughtS >= AI_EXTINGUISH_DELAY_S) {
      st.fireUnfoughtS = 0;
      st.extinguisherCharges = (st.extinguisherCharges ?? 2) - 1;
      if (rng.chance(AI_EXTINGUISH_CHANCE)) {
        for (const p of burning) st.parts[p.id]!.burning = false;
        return false;
      }
    }
  }
  const perS = spec.fireExplodeChancePerS ?? 0;
  for (const p of burning) {
    const k = p.kind === 'fuel' ? 1 : 0.5;
    if (rng.chance(1 - Math.pow(1 - perS * k, dt))) {
      st.destroyed = true;
      st.cause = `fire in the ${p.name} spread`;
      return true;
    }
  }
  // Build D1: a fire also eats the part it is in (when the spec says how fast), and a part burnt through is destroyed like any other.
  const eat = spec.burnPointsPerS ?? 0;
  if (eat > 0) {
    for (const p of burning) {
      const ps = st.parts[p.id]!;
      if (ps.destroyed) continue;
      ps.hp -= eat * dt;
      if (ps.hp <= 0) destroyPart(spec, st, p, rng);
    }
    if (st.destroyed) return true;
  }
  return false;
}

/** Fraction of the object's total structure points left (for a damage readout). */
export function healthFraction(spec: DamageSpec, st: DamageState): number {
  let have = 0;
  let max = 0;
  for (const p of spec.parts) {
    const ps = st.parts[p.id]!;
    have += Math.max(0, ps.hp);
    max += ps.maxHp;
  }
  return max > 0 ? have / max : 1;
}

/** The part a point (body axes) is inside, or null. */
export function partAt(spec: DamageSpec, p: Vec3): DamagePart | null {
  let best: DamagePart | null = null;
  let bestVol = Infinity;
  for (const q of spec.parts) {
    if (boxDistance(q.box, p) > 0) continue;
    const s = boxSize(q.box);
    const vol = s.x * s.y * s.z;
    if (vol < bestVol) {
      best = q;
      bestVol = vol;
    }
  }
  return best;
}

/** Closest distance from a point (body axes) to any part that is not destroyed, and which part. */
export function nearestPart(spec: DamageSpec, st: DamageState | null, p: Vec3): { part: DamagePart | null; distanceM: number } {
  let best: DamagePart | null = null;
  let bd = Infinity;
  for (const q of spec.parts) {
    if (st && st.parts[q.id]?.destroyed && q.kind !== 'structure') continue;
    const d = boxDistance(q.box, p);
    if (d < bd) {
      bd = d;
      best = q;
    }
  }
  return { part: best, distanceM: bd };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Build D1: damage that shows before a part is destroyed. A hurt part still flies, but worse; it may smoke, leak or burn.
// ---------------------------------------------------------------------------------------------------------------------------------

/** Fraction of a part's hit points left (0 destroyed, 1 sound). */
export function partHealth(st: DamageState, id: string): number {
  const ps = st.parts[id];
  if (!ps || ps.destroyed) return 0;
  return clamp(ps.hp / Math.max(ps.maxHp, 1e-9), 0, 1);
}

/**
 * How much of its job a part still does at health `h`: 1 sound, 0 gone. It falls slowly at first (a wing at half strength still carries about
 * 65 % of its lift), then faster. Estimated.
 */
export function capability(h: number): number {
  const x = clamp(h, 0, 1);
  return 1 - Math.pow(1 - x, 1.5);
}

export type DamageLevel = 'ok' | 'light' | 'heavy' | 'burning' | 'destroyed';

/** How hurt a part looks: sound, lightly hurt (under 70 % health), badly hurt (under 35 %), burning, or destroyed. */
export function partLevel(st: DamageState, id: string): DamageLevel {
  const ps = st.parts[id];
  if (!ps) return 'ok';
  if (ps.burning) return 'burning';
  if (ps.destroyed) return 'destroyed';
  const h = ps.hp / Math.max(ps.maxHp, 1e-9);
  return h < 0.35 ? 'heavy' : h < 0.7 ? 'light' : 'ok';
}

/** A part that gives off something when hurt: engines, tanks, hydraulics and anything that leaks smoke from light damage; everything else only when badly hurt. */
export function emitsFrom(p: DamagePart, level: DamageLevel): 'none' | 'smoke' | 'fire' | 'vapour' {
  if (level === 'burning') return 'fire';
  const leaks = (p.effects ?? []).some((e) => e.kind === 'leak');
  if (p.kind === 'fuel' || leaks) return level === 'light' || level === 'heavy' || level === 'destroyed' ? 'vapour' : 'none';
  const systems = p.kind === 'engine' || p.kind === 'hydraulic' || p.kind === 'avionics';
  if (systems) return level === 'light' || level === 'heavy' || level === 'destroyed' ? 'smoke' : 'none';
  if (p.kind === 'crew') return 'none';
  return level === 'heavy' || level === 'destroyed' ? 'smoke' : 'none';
}

/** Direct damage from something that is not a warhead (a cannon round): `points` to one part. */
export function applyDirectHit(spec: DamageSpec, st: DamageState, partId: string, points: number, rng: Rng, incendiary = false): PartHit | null {
  const p = spec.parts.find((q) => q.id === partId);
  const ps = st.parts[partId];
  if (!p || !ps || ps.destroyed || points <= 0) return null;
  ps.hp -= points;
  let destroyedNow = false;
  let fireNow = false;
  if (ps.hp <= 0) {
    destroyedNow = true;
    fireNow = destroyPart(spec, st, p, rng).fire;
  } else if (incendiary && p.burnChanceOnHit && !ps.burning && rng.chance(p.burnChanceOnHit)) {
    ps.burning = true;
    fireNow = true;
  }
  return { partId, name: p.name, fragments: 1, points, destroyedNow, fireNow };
}

/**
 * Record an exterior surface damage mark (bullet hole, autocannon puncture, shrapnel cluster, or blast scorch)
 * in aircraft body axes `[fwd, right, down]`, capped deterministically at MAX_SURFACE_MARKS (96).
 */
export function recordSurfaceMark(st: DamageState, mark: Omit<SurfaceDamageMark, 'id'>): SurfaceDamageMark {
  if (!st.marks) st.marks = [];
  const nextId = st.marks.length > 0 ? st.marks[st.marks.length - 1]!.id + 1 : 1;
  const dirLen = length(mark.localDir);
  const full: SurfaceDamageMark = {
    id: nextId,
    time: mark.time,
    partId: mark.partId,
    localPos: { ...mark.localPos },
    localDir: dirLen > 1e-6 ? scale(mark.localDir, 1 / dirLen) : { x: 0, y: 0, z: 1 },
    kind: mark.kind,
    caliberMm: mark.caliberMm,
    radiusM: mark.radiusM,
    seed: mark.seed,
  };
  st.marks.push(full);
  while (st.marks.length > MAX_SURFACE_MARKS) st.marks.shift();
  return full;
}

/** Closest point on axis-aligned box `b` to point `p` (body axes). */
function closestPointOnBox(b: [Vec3Tuple, Vec3Tuple], p: Vec3): Vec3 {
  return {
    x: clamp(p.x, Math.min(b[0][0], b[1][0]), Math.max(b[0][0], b[1][0])),
    y: clamp(p.y, Math.min(b[0][1], b[1][1]), Math.max(b[0][1], b[1][1])),
    z: clamp(p.z, Math.min(b[0][2], b[1][2]), Math.max(b[0][2], b[1][2])),
  };
}

/**
 * Deterministically generate exterior `blast` scorch and `shrapnel` puncture marks across parts hit by a flak, missile, or bomb burst.
 */
export function recordBurstSurfaceMarks(
  spec: DamageSpec,
  st: DamageState,
  hits: readonly PartHit[],
  burstBody: Vec3,
  time: number,
  rng: Rng,
  kind: 'flak' | 'missile' | 'bomb',
  caliberMm: number,
): void {
  if (hits.length === 0) return;
  const candidates: Array<{ part: DamagePart; hit: PartHit }> = [];
  for (const h of hits) {
    const part = spec.parts.find((p) => p.id === h.partId);
    if (!part) continue;
    candidates.push({ part, hit: h });
    if (candidates.length >= 4) break;
  }
  if (candidates.length === 0) return;

  // Pick closest struck part to the detonation for the primary blast scorch
  let primary = candidates[0]!;
  let bestDist = boxDistance(primary.part.box, burstBody);
  for (let i = 1; i < candidates.length; i++) {
    const d = boxDistance(candidates[i]!.part.box, burstBody);
    if (d < bestDist) {
      bestDist = d;
      primary = candidates[i]!;
    }
  }

  const pSurf = closestPointOnBox(primary.part.box, burstBody);
  const cPrim = boxCentre(primary.part.box);
  const toSurf = sub(pSurf, burstBody);
  const blastDir = length(toSurf) > 1e-4 ? normalize(toSurf) : normalize(sub(cPrim, burstBody));
  const blastRadius = clamp(
    (kind === 'bomb' ? 0.62 : kind === 'missile' ? 0.54 : 0.44) + Math.min(0.2, primary.hit.points / 180),
    0.4,
    0.76,
  );
  recordSurfaceMark(st, {
    time,
    partId: primary.part.id,
    localPos: pSurf,
    localDir: blastDir,
    kind: 'blast',
    caliberMm,
    radiusM: blastRadius,
    seed: Math.floor(rng.next() * 1_000_000),
  });

  // Scatter 2..5 shrapnel cluster marks on faces of struck parts facing the burst
  const shrapnelCount = clamp(1 + candidates.length + (kind === 'missile' ? 1 : 0), 2, 5);
  for (let i = 0; i < shrapnelCount; i++) {
    const { part } = candidates[i % candidates.length]!;
    const surf = closestPointOnBox(part.box, burstBody);
    const sz = boxSize(part.box);
    const jittered: Vec3 = {
      x: clamp(surf.x + (rng.next() - 0.5) * Math.min(sz.x * 0.7, 1.8), Math.min(part.box[0][0], part.box[1][0]), Math.max(part.box[0][0], part.box[1][0])),
      y: clamp(surf.y + (rng.next() - 0.5) * Math.min(sz.y * 0.7, 1.8), Math.min(part.box[0][1], part.box[1][1]), Math.max(part.box[0][1], part.box[1][1])),
      z: clamp(surf.z + (rng.next() - 0.5) * Math.min(sz.z * 0.7, 1.2), Math.min(part.box[0][2], part.box[1][2]), Math.max(part.box[0][2], part.box[1][2])),
    };
    const rawDir = sub(jittered, burstBody);
    const dir = length(rawDir) > 1e-4 ? normalize(rawDir) : blastDir;
    recordSurfaceMark(st, {
      time,
      partId: part.id,
      localPos: jittered,
      localDir: dir,
      kind: 'shrapnel',
      caliberMm,
      radiusM: 0.16 + rng.next() * 0.14,
      seed: Math.floor(rng.next() * 1_000_000),
    });
  }
}
