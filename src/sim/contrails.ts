import { atmosphere } from './atmosphere';
import { clamp, lerp, smoothstep, type Vec3 } from './vec';
import type { WeatherSystem } from './weather';

// Condensation trails, from the air the aircraft is flying through.
//
// 1. Does a trail form? The Schmidt-Appleman criterion: hot, wet exhaust mixing with cold air freezes only when the air is colder than a limit
//    that depends on pressure, on the damp in the air and on the engine (Schumann 1996). Near Iceland in winter that is above about 25,000 ft.
// 2. How long does it last? Ice in air that is dry with respect to ice is gone in seconds or a few minutes. In ice-supersaturated air it stays for hours.
// 3. What does it do meanwhile? It is carried along by the wind of its height, sinks about 100 m with the wake, and a lasting one spreads by tens
//    of metres a minute into a wide thin band (about 90 m wide after a minute, 2 km after an hour).
//
// The field below keeps every aircraft's trail as straight pieces in one flat array that the graphics card reads as it is. A piece is written when it is
// laid and never touched again: where it has drifted to and how wide it is now follow from its age. So old trails cost no processor time, and the
// aircraft that made them may be long gone. Pilots' eyes (combat/engagement.ts), the navigator and the weather briefing use the same rules.

/** The air at a place, as far as a trail cares. */
export interface TrailAir {
  tempK: number;
  pressurePa: number;
  /** Relative humidity with respect to ice: 1 is saturated; above that a trail lasts and spreads. */
  rhIce: number;
}

export interface TrailOutlook {
  /** 0 (no trail) to 1 (thick white). */
  strength: number;
  lifeS: number;
  /** How fast its width grows once the wake has died down, m/s. */
  spreadMs: number;
}

export const NO_TRAIL: Readonly<TrailOutlook> = { strength: 0, lifeS: 0, spreadMs: 0 };

/** The longest a trail is kept. Measured lasting trails live two to three hours on average. */
export const TRAIL_MAX_LIFE_S = 10_800;
/** A trail that lives longer than this counts as a lasting one. */
export const LASTING_S = 900;

/** Saturation vapour pressure over water and over ice, Pa (Murphy and Koop 2005 is exact; this Magnus form is within one percent here). */
const eWater = (tK: number): number => 611.2 * Math.exp((17.62 * (tK - 273.15)) / (tK - 30.03));
const eIce = (tK: number): number => 611.2 * Math.exp((22.46 * (tK - 273.15)) / (tK - 0.53));

/** Share of the fuel's heat that pushes the aircraft along; the rest warms the exhaust. */
export const JET_EFFICIENCY = 0.25;

/** The warmest air (kelvin) in which an engine leaves a trail. `rhWater` is the relative humidity over liquid water, 0..1. */
export function trailLimitK(pressurePa: number, rhWater: number, efficiency = JET_EFFICIENCY): number {
  // Slope of the mixing line: water vapour gained per degree lost (1.25 kg of water and 43.2 MJ of heat from a kilogram of kerosene).
  const slope = (1.25 * 1004 * pressurePa) / (0.622 * 43.2e6 * (1 - efficiency));
  const l = Math.log(Math.max(slope - 0.053, 1e-3));
  const touch = 226.69 + 9.43 * l + 0.72 * l * l;
  // In drier air the exhaust starts from less water, so the air has to be colder: where the mixing line meets the air's own vapour pressure.
  const u = clamp(rhWater, 0, 0.999);
  const top = eWater(touch);
  let lo = touch - 25;
  let hi = touch;
  for (let i = 0; i < 18; i++) {
    const t = (lo + hi) / 2;
    if (top - slope * (touch - t) > u * eWater(t)) hi = t;
    else lo = t;
  }
  return (lo + hi) / 2;
}

/** What an engine at `power` (0..1) leaves behind in this air. */
export function trailOutlook(air: TrailAir, power: number, reheat = 0, efficiency = JET_EFFICIENCY): TrailOutlook {
  const rhWater = (air.rhIce * eIce(air.tempK)) / eWater(air.tempK);
  const cold = smoothstep(0, 2, trailLimitK(air.pressurePa, rhWater, efficiency) - air.tempK);
  const strength = cold * smoothstep(0.03, 0.3, power) * (0.85 + 0.15 * clamp(reheat, 0, 1));
  if (strength < 0.02) return NO_TRAIL;
  const over = smoothstep(1, 1.12, air.rhIce);
  const lifeS = air.rhIce < 1 ? 12 / (1.03 - air.rhIce) : lerp(400, TRAIL_MAX_LIFE_S, over);
  return { strength, lifeS, spreadMs: 0.15 + 0.75 * over };
}

/** Height of the tropopause over air of this temperature at sea level, metres: low over polar air, high over mild air. */
export const tropopauseM = (seaLevelTempC: number): number => clamp(9300 + 170 * seaLevelTempC, 7800, 11_500);

function hash(x: number, y: number, z: number, seed: number): number {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(z, 1440662683) + Math.imul(seed, 1597334677)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth noise, 0..1. */
function noise3(x: number, y: number, z: number, seed: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const zi = Math.floor(z);
  const s = (f: number) => f * f * (3 - 2 * f);
  const fx = s(x - xi);
  const fy = s(y - yi);
  const fz = s(z - zi);
  const plane = (k: number) => lerp(
    lerp(hash(xi, yi, k, seed), hash(xi + 1, yi, k, seed), fx),
    lerp(hash(xi, yi + 1, k, seed), hash(xi + 1, yi + 1, k, seed), fx), fy,
  );
  return lerp(plane(zi), plane(zi + 1), fz);
}

/**
 * The upper air over a place. Damp and dry air lie in flat layers a few hundred metres thick and 100 km or more across, damper where there is a veil of
 * high cloud (0..1), and bone dry above the tropopause. `px`, `py`: the place in the drifting frame of the high cloud, so a layer moves with the wind.
 */
export function upperAir(z: number, seaLevelTempC: number, highCloud: number, px: number, py: number, seed: number): TrailAir {
  const top = tropopauseM(seaLevelTempC);
  // It cools 6.5 degrees a kilometre up to the tropopause and warms slowly above it.
  const tempK = 273.15 + seaLevelTempC - 0.0065 * Math.min(Math.max(z, 0), top) + 0.0012 * Math.max(z - top, 0);
  const n = 0.65 * noise3(px / 130_000, py / 130_000, z / 900, seed + 501) + 0.35 * noise3(px / 45_000, py / 45_000, z / 420, seed + 733);
  const damp = lerp(0.58, 1.06, smoothstep(0.05, 0.75, highCloud)) + (n - 0.5) * 1.25;
  const rhIce = lerp(clamp(damp, 0.12, 1.45), 0.08, smoothstep(top - 100, top + 700, z));
  return { tempK, pressurePa: atmosphere(z).pressure, rhIce };
}

/** The upper air of the flight's weather. */
export function trailAirAt(w: WeatherSystem, x: number, y: number, z: number): TrailAir {
  const d = w.drift[2]!;
  const veil = w.sampleMapAt(x, y)?.highCover ?? w.state.layers[2]!.cover;
  return upperAir(z, w.seaLevelTempAt(x, y), veil, x - d[0], y - d[1], w.weatherMap?.seed ?? 1986);
}

export interface TrailBand { fromM: number; toM: number }

/** The heights at which a jet leaves a trail over a place, and those at which it lasts, going by steps of 100 m; null for none. */
export function trailBands(airAt: (z: number) => TrailAir, ceilingM = 15_000): { any: TrailBand | null; lasting: TrailBand | null } {
  const find = (ok: (o: TrailOutlook) => boolean): TrailBand | null => {
    let best: TrailBand | null = null;
    let run: TrailBand | null = null;
    for (let z = 4000; z <= ceilingM; z += 100) {
      if (!ok(trailOutlook(airAt(z), 0.8))) { run = null; continue; }
      run = run ? { fromM: run.fromM, toM: z } : { fromM: z, toM: z };
      if (!best || run.toM - run.fromM >= best.toM - best.fromM) best = run;
    }
    return best;
  };
  return { any: find((o) => o.strength > 0.3), lasting: find((o) => o.strength > 0.3 && o.lifeS >= LASTING_S) };
}

/** How plainly a trail shows where its aircraft is, 0..1: a streak of a few hundred metres hardly, one of 8 km or more fully. */
export const trailShow = (o: TrailOutlook, speedMs: number): number => o.strength * smoothstep(300, 8000, Math.min(o.lifeS, 120) * speedMs);

/** How far off a trail that shows plainly is picked out in a clear sky, m. */
export const TRAIL_SEEN_M = 45_000;

/** How much farther than the bare aircraft its trail lets a pilot see it: by day a white line kilometres long points at the aircraft that draws it. */
export const trailSightFactor = (sunZ: number, show: number | undefined): number => (sunZ > 0 ? 1 + 2 * Math.min(1, Math.max(0, show ?? 0)) : 1);

// ---- The trails in the sky ----

/** Numbers per piece in `ContrailField.data`. Seven groups of four:
 *  0 start east, north, up, laid at (s) | 1 end, the same | 2 wind at the start east, north; at the end east, north |
 *  3 life at the start, at the end (s); strength at the start, at the end | 4 direction at the start, spread (m/s) |
 *  5 direction at the end, distance along the trail at the start (m) | 6 length (m), size of the aircraft (1 = fighter; below zero: engine smoke), number for the noise, free */
export const TRAIL_STRIDE = 28;

/** Longest straight piece, m. The ends of a piece hold the air's values, and what lies between is a straight line. */
const PIECE_M = 2000;
/** A turn or climb of this much ends a piece (cosine of 3.5 degrees). */
const BEND_COS = Math.cos(0.061);
/** Shorter than this is not worth a piece, m. */
const PIECE_MIN_M = 25;
/** Farther between two looks than this is a jump (a skipped leg), not flight, m. */
const JUMP_M = 6000;
/** How far back a trail is drawn for an aircraft that was already up when the flight met it, s. */
const BEFORE_S = 1500;
const BEFORE_STEP_S = 7;

export interface TrailMaker {
  id: string;
  pos: Vec3;
  vel: Vec3;
  /** 0..1. */
  power: number;
  reheat: number;
  /** 1 for a fighter, about 3 for a big four-engined aircraft. */
  size: number;
  /** Engine smoke (engineSmoke.ts) instead of condensation: what it leaves behind now. */
  smoke?: () => TrailOutlook;
  /** Where it was this many seconds ago, if it was up long before it was first seen. */
  before?: (agoS: number) => { pos: Vec3; vel: Vec3 } | null;
}

interface Node { x: number; y: number; z: number; t: number; e: number; n: number; life: number; strength: number; dx: number; dy: number; dz: number; spread: number }
interface Strand { slot: number; last: Node; along: number; seed: number; size: number; lookAtS: number; look: TrailOutlook; wind: { east: number; north: number }; pos: Vec3; seenS: number }

export interface TrailWorld {
  airAt: (x: number, y: number, z: number) => TrailAir;
  windAt: (x: number, y: number, z: number) => { east: number; north: number };
}

export class ContrailField {
  readonly data: Float32Array;
  /** Pieces that may hold something: 0 to `count`. */
  count = 0;
  /** Pieces written since the reader last cleared them. */
  readonly dirty = new Set<number>();
  private readonly strands = new Map<string, Strand>();
  private readonly deadAt: Float64Array;
  private cursor = 0;
  private seeds = 0;

  constructor(private readonly world: TrailWorld, readonly capacity = 8192) {
    this.data = new Float32Array(capacity * TRAIL_STRIDE);
    this.deadAt = new Float64Array(capacity).fill(-Infinity);
  }

  /** What an aircraft leaves behind now (for eyes: see `trailShow`). */
  outlook(id: string): TrailOutlook { return this.strands.get(id)?.look ?? NO_TRAIL; }

  /** Pieces still in the sky. */
  alive(timeS: number): number {
    let n = 0;
    for (let i = 0; i < this.count; i++) if (this.deadAt[i]! > timeS) n++;
    return n;
  }

  /** Once a frame while time passes: every aircraft in the air. Those left out have stopped making a trail; what they laid stays. */
  step(makers: Iterable<TrailMaker>, timeS: number): void {
    for (const m of makers) this.lay(m, timeS);
    for (const [id, s] of this.strands) if (s.seenS < timeS) this.strands.delete(id);
  }

  clear(): void {
    this.strands.clear();
    this.deadAt.fill(-Infinity);
    this.data.fill(0);
    for (let i = 0; i < this.count; i++) this.dirty.add(i);
  }

  private lay(m: TrailMaker, timeS: number): void {
    let s = this.strands.get(m.id);
    const speed = Math.hypot(m.vel.x, m.vel.y, m.vel.z);
    if (!s || Math.hypot(m.pos.x - s.pos.x, m.pos.y - s.pos.y, m.pos.z - s.pos.z) > JUMP_M) {
      const look = this.lookOf(m);
      s = {
        slot: -1, last: this.node(m.pos, m.vel, timeS, look, this.world.windAt(m.pos.x, m.pos.y, m.pos.z)), along: 0, seed: this.seeds++ % 97, size: m.smoke ? -m.size : m.size,
        lookAtS: timeS + 0.5, look, wind: this.world.windAt(m.pos.x, m.pos.y, m.pos.z), pos: { ...m.pos }, seenS: timeS,
      };
      if (m.before) this.layBefore(s, m, timeS);
      this.strands.set(m.id, s);
      return;
    }
    s.seenS = timeS;
    if (timeS >= s.lookAtS) {
      s.lookAtS = timeS + 0.5;
      s.look = this.lookOf(m);
      s.wind = this.world.windAt(m.pos.x, m.pos.y, m.pos.z);
    }
    s.pos.x = m.pos.x; s.pos.y = m.pos.y; s.pos.z = m.pos.z;
    if (speed < 30) return;
    this.extend(s, this.node(m.pos, m.vel, timeS, s.look, s.wind));
  }

  private lookOf(m: TrailMaker): TrailOutlook { return m.smoke ? m.smoke() : this.lookAt(m.pos, m.power, m.reheat); }

  private lookAt(p: Vec3, power: number, reheat: number): TrailOutlook {
    // Too warm for a trail anywhere on earth below this.
    return p.z < 4000 ? NO_TRAIL : trailOutlook(this.world.airAt(p.x, p.y, p.z), power, reheat);
  }

  private node(p: Vec3, v: Vec3, t: number, o: TrailOutlook, w: { east: number; north: number }): Node {
    // The way it flies through the air, not over the ground: the trail drifts with the air, so that is the way it lies.
    const vx = v.x - w.east;
    const vy = v.y - w.north;
    const k = 1 / Math.max(Math.hypot(vx, vy, v.z), 1);
    return { x: p.x, y: p.y, z: p.z, t, e: w.east, n: w.north, life: o.lifeS, strength: o.strength, dx: vx * k, dy: vy * k, dz: v.z * k, spread: o.spreadMs };
  }

  /** Draws the open piece out to here, and closes it when it is long enough or no longer straight. */
  private extend(s: Strand, b: Node): void {
    const a = s.last;
    if (a.strength <= 0 && b.strength <= 0) {
      s.last = b;
      s.slot = -1;
      return;
    }
    const len = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    if (len < 1) return;
    if (s.slot < 0) s.slot = this.take(b.t);
    this.write(s.slot, a, b, s, len);
    const straight = a.dx * b.dx + a.dy * b.dy + a.dz * b.dz;
    if (len > PIECE_M || (len > PIECE_MIN_M && straight < BEND_COS) || (a.strength > 0) !== (b.strength > 0)) {
      s.last = b;
      s.along += len;
      s.slot = -1;
    }
  }

  private layBefore(s: Strand, m: TrailMaker, timeS: number): void {
    const now = s.last;
    let first = true;
    for (let ago = BEFORE_S; ago > 0; ago -= BEFORE_STEP_S) {
      const p = m.before!(ago);
      if (!p) continue;
      const wind = this.world.windAt(p.pos.x, p.pos.y, p.pos.z);
      // The air it flew through then has moved on with the wind since; that is where its damp is looked up now.
      const look = this.lookAt({ x: p.pos.x + wind.east * ago, y: p.pos.y + wind.north * ago, z: p.pos.z }, m.power, m.reheat);
      const node = this.node(p.pos, p.vel, timeS - ago, look, wind);
      if (first || look.lifeS < ago) { s.last = node; s.slot = -1; first = false; continue; }
      this.extend(s, node);
    }
    if (first) return;
    if (Math.hypot(now.x - s.last.x, now.y - s.last.y, now.z - s.last.z) < JUMP_M) this.extend(s, now);
    s.last = now;
    s.slot = -1;
  }

  /** A free place; when there is none, the piece that has the least time left of those looked at gives way. */
  private take(timeS: number): number {
    // Smoke is soon gone: use its places again rather than keep a long list of empty ones.
    for (let i = 0; i < 8 && this.count > 0; i++) {
      this.cursor = (this.cursor + 1) % this.count;
      if (this.deadAt[this.cursor]! < timeS) return this.cursor;
    }
    if (this.count < this.capacity) return this.count++;
    let best = this.cursor;
    for (let i = 0; i < 256; i++) {
      this.cursor = (this.cursor + 1) % this.capacity;
      if (this.deadAt[this.cursor]! < this.deadAt[best]!) best = this.cursor;
      if (this.deadAt[best]! < timeS) break;
    }
    return best;
  }

  private write(slot: number, a: Node, b: Node, s: Strand, len: number): void {
    // Where a trail begins or ends, the other end's life holds: only its strength runs out.
    const lifeA = a.strength > 0 ? a.life : b.life;
    const lifeB = b.strength > 0 ? b.life : a.life;
    this.data.set([
      a.x, a.y, a.z, a.t, b.x, b.y, b.z, b.t, a.e, a.n, b.e, b.n, lifeA, lifeB, a.strength, b.strength,
      a.dx, a.dy, a.dz, a.strength > 0 ? a.spread : b.spread, b.dx, b.dy, b.dz, s.along, len, s.size, s.seed, b.strength > 0 ? b.spread : a.spread,
    ], slot * TRAIL_STRIDE);
    this.deadAt[slot] = Math.max(a.t + lifeA, b.t + lifeB);
    this.dirty.add(slot);
  }
}
