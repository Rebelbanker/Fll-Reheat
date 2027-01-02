import { atmosphere } from './atmosphere';
import { Rng } from './battle/rng';
import type { DamageSpec, DamageState } from './combat/damage';
import type { Engagement } from './combat/engagement';
import { bodyAxes } from './attitude';
import { qRotate, type Quat, type Vec3 } from './vec';

// Aircrew who leave an aircraft: seat, small parachute, main parachute, drift with the wind, landing. The player's own ejection
// (`ejection.ts`) and everybody else's use the same flyer. Pure sums, no Three.js.
//
// Sources: RAF manual AP3456 part 2 section 3 (drogue gun 0.5 s, main parachute held shut above 10,000 ft; GQ aeroconical 5.2 m about 6 m/s and
// steady; Irvin 24 ft 5.5 to 7.5 m/s and swinging); Martin-Baker's history of Mk 1 to Mk 10 (main parachute 1.5 s after the seat moves); K-36 main
// parachute opens at up to 650 km/h, western ones about 400 (techinsider.ru). Figures marked ESTIMATED have no source.

export type SeatKind = 'mb' | 'k36';
export type CanopyKind = 'gq' | 'irvin' | 'sov' | 'c9';
export type KitKind = 'raf' | 'us' | 'nato' | 'sov' | 'sovnavy';

export interface EscapeFit { seat: SeatKind; canopy: CanopyKind; kit: KitKind; crew: number }

/** Aircraft whose crews have ejection seats. The others (transports, helicopters, the Tu-95 and A-50) have none, so nobody gets out. */
const FITS: Record<string, EscapeFit> = {
  tsr2: { seat: 'mb', canopy: 'gq', kit: 'raf', crew: 2 },
  'lightning-f6': { seat: 'mb', canopy: 'irvin', kit: 'raf', crew: 1 },
  'f-14a': { seat: 'mb', canopy: 'c9', kit: 'us', crew: 2 },
  'f-15c': { seat: 'mb', canopy: 'c9', kit: 'us', crew: 1 },
  'f-16a': { seat: 'mb', canopy: 'c9', kit: 'us', crew: 1 },
  'f-5e': { seat: 'mb', canopy: 'c9', kit: 'us', crew: 1 },
  'ja-37': { seat: 'mb', canopy: 'irvin', kit: 'nato', crew: 1 },
  'mig-21bis': { seat: 'k36', canopy: 'sov', kit: 'sov', crew: 1 },
  'mig-23mld': { seat: 'k36', canopy: 'sov', kit: 'sov', crew: 1 },
  'mig-25pd': { seat: 'k36', canopy: 'sov', kit: 'sov', crew: 1 },
  'mig-29': { seat: 'k36', canopy: 'sov', kit: 'sov', crew: 1 },
  'mig-31': { seat: 'k36', canopy: 'sov', kit: 'sov', crew: 2 },
  'su-25': { seat: 'k36', canopy: 'sov', kit: 'sov', crew: 1 },
  'su-27s': { seat: 'k36', canopy: 'sov', kit: 'sov', crew: 1 },
  'tu-16k': { seat: 'k36', canopy: 'sov', kit: 'sovnavy', crew: 6 },
  'tu-22m3': { seat: 'k36', canopy: 'sov', kit: 'sovnavy', crew: 4 },
  'yak-38': { seat: 'k36', canopy: 'sov', kit: 'sovnavy', crew: 1 },
};

/** The escape equipment of an aircraft. One that is not in the list (from a mod) has what its side's fighters have. */
export function escapeFit(id: string, team: 'blue' | 'red', category?: string): EscapeFit | null {
  const known = FITS[id];
  if (known) return known;
  if (category !== 'fighter' && category !== 'strike') return null;
  return team === 'red' ? { seat: 'k36', canopy: 'sov', kit: 'sov', crew: 1 } : { seat: 'mb', canopy: 'c9', kit: 'nato', crew: 1 };
}

interface CanopyData { sinkMs: number; swingRad: number }
const CANOPY: Record<CanopyKind, CanopyData> = {
  gq: { sinkMs: 6.0, swingRad: 0.035 },
  irvin: { sinkMs: 6.5, swingRad: 0.19 },
  sov: { sinkMs: 6.0, swingRad: 0.10 }, // ESTIMATED
  c9: { sinkMs: 6.4, swingRad: 0.17 }, // ESTIMATED
};
/** Main parachute: earliest time, greatest speed it may open at, and the height above which it stays shut. */
const SEAT: Record<SeatKind, { mainS: number; mainMs: number; holdM: number }> = {
  mb: { mainS: 1.5, mainMs: 111, holdM: 3048 },
  k36: { mainS: 1.1, mainMs: 180, holdM: 5000 }, // time and height ESTIMATED
};
const RHO0 = 1.225;
const G0 = 9.81;
/** Mass under the parachute and in the seat, kg. ESTIMATED. */
const MAN_KG = 105;
const SEAT_KG = 195;
const GUN_MS = 20;
const ROCKET_S = 0.28;
const ROCKET_MS2 = 105;
/** Faster than this towards the ground, nobody walks away (AP3456: 8 m/s is the most without injury). */
const DEADLY_MS = 14;
/** How long the lines and the cloth take to run out before it fills, s. */
export const CHUTE_RUNOUT_S = 0.4;

export interface Jumper {
  id: string;
  team: 'blue' | 'red';
  fit: EscapeFit;
  phase: 'seat' | 'chute' | 'down';
  /** The hips, sim world axes. */
  pos: Vec3;
  vel: Vec3;
  ageS: number;
  /** Seconds since the main parachute left its pack, and how far it has filled (0 to 1). */
  chuteS: number;
  open: number;
  fillS: number;
  /** The way he faces, and how far he swings to the side and ahead (radians). */
  yawRad: number;
  swingX: number;
  swingY: number;
  swingPhase: number;
  /** The seat once he is out of it: it falls on its own. */
  seatPos: Vec3 | null;
  seatVel: Vec3;
  /** The attitude of the seat while he sits in it. */
  q: Quat;
  spinRad: number;
  assured: boolean;
  /** After landing. */
  downS: number;
  wet: boolean;
  alive: boolean;
  /** Rise of the ground per metre east and north where he lies, and the way the wind lays the parachute. */
  slopeE: number;
  slopeN: number;
  leeRad: number;
  wind: Vec3;
  windDueS: number;
}

export type WindAt = (p: Vec3, t: number) => Vec3;
type GroundAt = (x: number, y: number) => number;

/** Fire a seat from an aircraft. `seat` counts from the front; `assured` keeps an inverted or diving jet from throwing him into the ground. */
export function fireSeat(id: string, team: 'blue' | 'red', fit: EscapeFit, pos: Vec3, vel: Vec3, q: Quat, seat: number, rng: Rng, assured = false): Jumper {
  const at = qRotate(q, { x: 5 - seat * 1.6, y: 0, z: -1.6 });
  const ax = bodyAxes(q);
  let up = { x: -ax.d.x - 0.18 * ax.f.x, y: -ax.d.y - 0.18 * ax.f.y, z: -ax.d.z - 0.18 * ax.f.z };
  if (assured && up.z < 0.6) {
    const h = Math.hypot(up.x, up.y) || 1;
    up = { x: (up.x / h) * 0.8, y: (up.y / h) * 0.8, z: 0.6 };
  }
  const swingPhase = rng.next() * 6.28;
  return {
    id, team, fit, phase: 'seat',
    pos: { x: pos.x + at.x, y: pos.y + at.y, z: pos.z + (assured ? Math.max(at.z, 1.5) : at.z) },
    vel: { x: vel.x + up.x * GUN_MS, y: vel.y + up.y * GUN_MS, z: (assured ? Math.max(vel.z, -25) : vel.z) + up.z * GUN_MS },
    ageS: 0, chuteS: 0, open: 0, fillS: 1.5, yawRad: Math.atan2(vel.x, vel.y), swingX: 0, swingY: 0, swingPhase,
    seatPos: null, seatVel: { x: 0, y: 0, z: 0 }, q: { ...q }, spinRad: 0, assured,
    downS: 0, wet: false, alive: true, slopeE: 0, slopeN: 0, leeRad: 0, wind: { x: 0, y: 0, z: 0 }, windDueS: 0,
  };
}

/** Drag towards the speed of the air, worked out so that it stays steady however hard it pulls. */
function slow(v: Vec3, wind: Vec3, rho: number, cda: number, kg: number, dt: number): void {
  const dx = v.x - wind.x, dy = v.y - wind.y, dz = v.z - wind.z;
  const k = 1 / (1 + ((rho * cda) / (2 * kg)) * Math.hypot(dx, dy, dz) * dt);
  v.x = wind.x + dx * k;
  v.y = wind.y + dy * k;
  v.z = wind.z + dz * k;
}

export function stepJumper(j: Jumper, dt: number, t: number, groundAt: GroundAt, windAt: WindAt | undefined): void {
  j.ageS += dt;
  if (j.seatPos) {
    j.seatVel.z -= G0 * dt;
    slow(j.seatVel, j.wind, RHO0, 0.9, 85, dt);
    j.seatPos.x += j.seatVel.x * dt; j.seatPos.y += j.seatVel.y * dt; j.seatPos.z += j.seatVel.z * dt;
    j.spinRad += dt * 2.4;
    if (j.seatPos.z <= Math.max(0, groundAt(j.seatPos.x, j.seatPos.y))) j.seatPos = null;
  }
  if (j.phase === 'down') { j.downS += dt; return; }

  j.windDueS -= dt;
  if (windAt && j.windDueS <= 0) { j.windDueS = 0.25; j.wind = windAt(j.pos, t); }
  const rho = atmosphere(j.pos.z).density;
  const speed = Math.hypot(j.vel.x - j.wind.x, j.vel.y - j.wind.y, j.vel.z - j.wind.z);
  j.vel.z -= G0 * dt;
  if (j.phase === 'seat') {
    if (j.ageS < ROCKET_S) {
      const ax = bodyAxes(j.q);
      j.vel.x -= ax.d.x * ROCKET_MS2 * dt; j.vel.y -= ax.d.y * ROCKET_MS2 * dt;
      j.vel.z += (j.assured ? Math.max(-ax.d.z, 0.6) : -ax.d.z) * ROCKET_MS2 * dt;
    }
    // The drogue is fired after half a second and is reefed while it is still very fast.
    const drogue = 1.1 * Math.min(1, Math.max(0, (j.ageS - 0.5) / 0.6)) * Math.min(1, (120 / Math.max(speed, 1)) ** 2);
    slow(j.vel, j.wind, rho, 0.7 + drogue, SEAT_KG, dt);
    const s = SEAT[j.fit.seat];
    if (j.ageS >= s.mainS && j.pos.z <= s.holdM && (speed <= s.mainMs || j.ageS > 4)) {
      j.phase = 'chute';
      j.seatPos = { ...j.pos };
      j.seatVel = { x: j.vel.x * 0.9, y: j.vel.y * 0.9, z: j.vel.z - 3 };
      // A parachute fills over a number of its own widths, so the faster he falls the sooner it is open.
      j.fillS = Math.min(2.2, Math.max(0.7, 50 / Math.max(speed, 1)));
    }
  } else {
    j.chuteS += dt;
    const c = CANOPY[j.fit.canopy];
    j.open = Math.min(1, Math.max(0, (j.chuteS - CHUTE_RUNOUT_S) / j.fillS));
    const full = (2 * MAN_KG * G0) / (RHO0 * c.sinkMs * c.sinkMs);
    slow(j.vel, j.wind, rho, 0.7 + (full - 0.7) * j.open * j.open, MAN_KG, dt);
    // A flat canopy swings like a pendulum about as long as its lines; the jerk of the opening dies away.
    const w = 1.2 * j.ageS + j.swingPhase;
    const jerk = 0.35 * Math.exp(-j.chuteS * 0.35) * Math.min(1, j.chuteS);
    j.swingX = j.open * (c.swingRad * Math.sin(w) + jerk * Math.sin(w * 1.2));
    j.swingY = j.open * (c.swingRad * 0.7 * Math.sin(w * 0.93 + 1.3) + jerk * Math.cos(w));
    j.yawRad += dt * 0.12 * Math.sin(j.ageS * 0.21 + j.swingPhase);
  }
  j.pos.x += j.vel.x * dt; j.pos.y += j.vel.y * dt; j.pos.z += j.vel.z * dt;

  const g = groundAt(j.pos.x, j.pos.y);
  const floor = Math.max(0, g);
  if (j.pos.z <= floor + 1) {
    j.alive = -j.vel.z <= DEADLY_MS;
    j.wet = g <= 0;
    j.pos.z = floor + 1;
    if (!j.wet) {
      j.slopeE = (groundAt(j.pos.x + 4, j.pos.y) - groundAt(j.pos.x - 4, j.pos.y)) / 8;
      j.slopeN = (groundAt(j.pos.x, j.pos.y + 4) - groundAt(j.pos.x, j.pos.y - 4)) / 8;
    }
    j.leeRad = Math.hypot(j.wind.x, j.wind.y) > 0.3 ? Math.atan2(j.wind.x, j.wind.y) : j.yawRad;
    j.vel = { x: 0, y: 0, z: 0 };
    j.phase = 'down';
    j.downS = 0;
  }
}

/** Seats that fail, hoods that jam, crews who wait too long: lost even when nothing touched the cockpit. ESTIMATED. */
const BAD_LUCK = 0.08;
/** Pressure on the cockpit from which a crew is in danger, and at which nobody lives, kPa. ESTIMATED from figures for lung damage. */
const SHOCK_KPA = [150, 600] as const;

/**
 * The chance that a man in this cockpit is dead or cannot pull the handle, 0 to 1. It follows from the hits themselves: what the fragments did
 * to the cockpit, and how hard the blast was there. So a big warhead from ahead is nearly always the end, and a small one in the tail is not.
 */
export function crewDeathChance(spec: DamageSpec | undefined, st: DamageState | null | undefined): number {
  const part = spec?.parts.find((p) => p.kind === 'crew');
  const cockpit = part && st?.parts[part.id];
  if (!cockpit) return BAD_LUCK;
  if (cockpit.destroyed) return 1;
  const hurt = Math.min(1, Math.max(0, 1 - cockpit.hp / Math.max(cockpit.maxHp, 1e-9))) ** 0.8;
  const shock = Math.min(1, Math.max(0, ((st.crewShockKpa ?? 0) - SHOCK_KPA[0]) / (SHOCK_KPA[1] - SHOCK_KPA[0])));
  return 1 - (1 - BAD_LUCK) * (1 - hurt) * (1 - shock);
}

/** Nobody lives through an ejection faster than this through thick air, m/s indicated (about 650 kt). ESTIMATED. */
const TOO_FAST_MS = 335;
const MOST = 24;

/** Watches every aircraft but the player's and lets its crew out when it is lost. */
export class CrewEscape {
  readonly jumpers: Jumper[] = [];
  private readonly seen = new Set<string>();
  private readonly due: Array<{ atS: number; id: string; fit: EscapeFit; seat: number; rng: Rng }> = [];

  reset(): void {
    this.jumpers.length = 0;
    this.due.length = 0;
    this.seen.clear();
  }

  step(dt: number, eng: Engagement, groundAt: GroundAt): void {
    const t = eng.time;
    for (const a of eng.targets) {
      if (!a.fall || a.down || this.seen.has(a.id)) continue;
      this.seen.add(a.id);
      const fit = escapeFit(a.data.id, a.team, a.fighterAi || a.fighterRole ? 'fighter' : undefined);
      if (!fit) continue;
      const death = crewDeathChance(a.data.damage, a.damage);
      if (death >= 1) continue;
      // A dice of its own, so that the fight goes exactly as it would without parachutes.
      let seed = Math.round(t * 100);
      for (const ch of a.id) seed = (Math.imul(seed, 31) + ch.charCodeAt(0)) >>> 0;
      const rng = new Rng(seed);
      const first = 0.6 + 2.6 * rng.next();
      // The back seats go first, so that the man in front does not burn them.
      for (let i = 0; i < fit.crew; i++) if (!rng.chance(death)) this.due.push({ atS: t + first + (fit.crew - 1 - i) * 0.45, id: a.id, fit, seat: i, rng });
    }
    for (let i = this.due.length - 1; i >= 0; i--) {
      const d = this.due[i]!;
      if (t < d.atS) continue;
      this.due.splice(i, 1);
      const a = eng.targets.find((x) => x.id === d.id);
      if (!a || a.down) continue;
      const v = a.fall?.vel ?? a.entity.vel;
      if (Math.hypot(v.x, v.y, v.z) * Math.sqrt(atmosphere(a.entity.pos.z).density / RHO0) > TOO_FAST_MS) continue;
      this.jumpers.push(fireSeat(`${d.id}:${d.seat}`, a.team, d.fit, a.entity.pos, v, a.entity.q, d.seat, d.rng));
      if (this.jumpers.length > MOST) {
        const old = this.jumpers.findIndex((j) => j.phase === 'down');
        this.jumpers.splice(Math.max(old, 0), 1);
      }
    }
    for (const j of this.jumpers) stepJumper(j, dt, t, groundAt, eng.b.env.windAt);
  }

  /** After the player's own jet has crashed the fight stands still, but those in the air still come down. */
  stepAlone(dt: number, t: number, groundAt: GroundAt, windAt: WindAt | undefined): void {
    for (const j of this.jumpers) stepJumper(j, dt, t, groundAt, windAt);
  }
}
