import type { Vec3Tuple } from '../aircraft';
import { atmosphere } from '../atmosphere';
import type { Rng } from '../battle/rng';
import type { WeaponSpec } from '../weapons';
import { G0, add, dot, length, normalize, qRotate, qRotateInv, scale, sub, type Quat, type Vec3 } from '../vec';
import { applyDirectHit, boxDistance, type DamagePart, type DamageSpec, type DamageState, type PartHit } from './damage';

// Build D1: a defensive cannon with a gunner (the Bear's tail turret). Plain physics and a simple gunner:
//  - the gunner's radar picks you up inside the turret's field of fire and `trackRangeM`, and the turret follows you from then on; he needs
//    a few seconds to build a firing solution (`lockMinS`..`lockMaxS`) and only fires inside `engageRangeM`, with the ground not in the way;
//  - the fire-control computer does not know your velocity, it smooths it (`velTauS`), so it lags when you manoeuvre or change speed, and
//    the lead it works out from that estimate is wrong by however far you have turned since (Build D2);
//  - the turret is a hydraulic mount with a slew limit (`slewDegS`) and a servo lag (`servoTauS`): it cannot swing as fast as a close crossing
//    needs, and it takes a second or so to swing onto a jet that has just been picked up (Build D2);
//  - his aim error starts large and falls the longer he keeps you locked, and it grows with how fast you cross his line;
//  - a burst is a second or two of fire, then a pause; each round has its own scatter;
//  - a shell is a point mass with drag and gravity, found against the jet's damage boxes along its path (not just at the end of a step);
//  - a hit does damage to the part it bursts in and the parts within a metre or so, from the shell's energy and its explosive.
// Every number is in the target's "gun" block (content/targets/tu-95/target.json), most of them estimates, tuned by tests/gun.test.ts.

export interface GunSpec {
  /** The muzzle, [forward, right, down] metres in the shooter's body axes. */
  muzzleM: Vec3Tuple;
  barrels: number;
  roundsPerMinPerBarrel: number;
  muzzleMs: number;
  shellKg: number;
  ammoRounds: number;
  /** Every Nth round is a tracer, and every Nth an incendiary (0: none). */
  tracerEvery: number;
  incendiaryEvery: number;
  /** He opens fire inside this range, metres; shells stop being followed at `maxRangeM`. */
  engageRangeM: number;
  maxRangeM: number;
  /** The field of fire: a cone about the line straight behind the shooter, half-angle in degrees. */
  coneHalfAngleDeg: number;
  /** The damage part that is the gunner: with it destroyed the gun is silent. */
  crewPart: string;
  gunner: {
    /** Radar track: the turret follows a jet inside this range (metres) and the field of fire; it fires only inside `engageRangeM`. */
    trackRangeM: number;
    /** Seconds from the first radar track to a usable firing solution: a random time between these for each new track. */
    lockMinS: number;
    lockMaxS: number;
    /** Time constant (seconds) of the velocity smoothing in his fire-control computer: the longer, the more a manoeuvre fools his lead. */
    velTauS: number;
    /** The turret's slew rate (degrees a second) and servo time constant (seconds). */
    slewDegS: number;
    servoTauS: number;
    /** Seconds after the lock for his aim to settle (about 63 % of the way). */
    acquireS: number;
    /** His settled aim error, milliradians (1 mrad = 1 m at 1 km), and how much extra per milliradian a second the jet crosses his line. */
    trackMrad: number;
    crossingGain: number;
    /** The scatter of each round, milliradians. */
    dispersionMrad: number;
    /** How fast his aim error wanders, seconds. */
    wanderS: number;
  };
  burst: { minS: number; maxS: number; pauseMinS: number; pauseMaxS: number };
  /** Damage per hit: points from the explosive, per kilojoule of the shell's energy, how deep it goes in before it bursts and how far the burst reaches. */
  damage: { hePoints: number; pointsPerKj: number; burstDepthM: number; reachM: number };
}

/** Shell drag: speed falls as exp(-k x) along the path (about 65 % left after a kilometre). Estimated. */
export const SHELL_DRAG_PER_M = 4.3e-4;
/** A shell that has flown this long is gone. */
export const SHELL_LIFE_S = 5;

export interface Shell {
  pos: Vec3;
  vel: Vec3;
  prevPos: Vec3;
  ageS: number;
  tracer: boolean;
  incendiary: boolean;
  by: string;
  rocketWarhead?: { name: string; warhead: NonNullable<WeaponSpec['warhead']>; team: 'blue' | 'red' };
  groundDmg?: { armour: number; soft: number; team: 'blue' | 'red' };
}

export type GunMode = 'idle' | 'burst' | 'pause';

export interface GunState {
  ammo: number;
  mode: GunMode;
  /** Seconds left in this burst or pause. */
  modeS: number;
  /** How long the gunner has had a target in his arc and range. */
  trackS: number;
  roundsOwed: number;
  shot: number;
  /** His aim error now, milliradians (two across the line of sight). */
  biasX: number;
  biasY: number;
  /** True while rounds are leaving the barrels (the view draws a muzzle flash). */
  firing: boolean;
  /** Build D2: how long the radar track needs to give a firing solution (null: not rolled yet), and for how long the track has been out. */
  lockNeedS: number | null;
  coastS: number;
  /** His estimate of the jet's velocity (smoothed, so it lags a manoeuvre) and where the barrels point now, both in the world's axes. */
  estVel: Vec3 | null;
  point: Vec3 | null;
}

export function newGunState(spec: GunSpec): GunState {
  return { ammo: spec.ammoRounds, mode: 'idle', modeS: 0, trackS: 0, roundsOwed: 0, shot: 0, biasX: 0, biasY: 0, firing: false, lockNeedS: null, coastS: 0, estVel: null, point: null };
}

export interface GunContext {
  /** The shooter's position, velocity and attitude (body axes forward, right, down). */
  pos: Vec3;
  vel: Vec3;
  q: Quat;
  /** The jet being shot at. */
  targetPos: Vec3;
  targetVel: Vec3;
  /** Is the gunner alive, and is the ground out of the way? */
  crewAlive: boolean;
  losClear: boolean;
}

export interface GunStep {
  shells: Shell[];
  /** True on the step a burst starts. */
  burstStarted: boolean;
  burstS: number;
}

/** Where the muzzle is, in the world. */
export const muzzleWorld = (spec: GunSpec, pos: Vec3, q: Quat): Vec3 => add(pos, qRotate(q, { x: spec.muzzleM[0], y: spec.muzzleM[1], z: spec.muzzleM[2] }));

/** Is the target inside the gun's field of fire and range? Returns the range and the angle off the tail line in degrees (or null). */
export function inField(spec: GunSpec, ctx: GunContext, limitM: number = spec.engageRangeM): { rangeM: number; offAxisDeg: number } | null {
  const m = muzzleWorld(spec, ctx.pos, ctx.q);
  const d = sub(ctx.targetPos, m);
  const rangeM = length(d);
  if (rangeM < 1) return null;
  const aft = qRotate(ctx.q, { x: -1, y: 0, z: 0 });
  const off = (Math.acos(Math.max(-1, Math.min(1, dot(d, aft) / rangeM))) * 180) / Math.PI;
  if (off > spec.coneHalfAngleDeg || rangeM > limitM) return null;
  return { rangeM, offAxisDeg: off };
}

/**
 * The direction to fire to hit a target that keeps going as it is: lead, drop and drag worked out together. The shell must leave with a
 * speed (in the ground's frame) that carries it to where the target will be after the time of flight; the muzzle adds `muzzleMs` to the
 * shooter's own velocity, so the flight time is adjusted until the two agree.
 */
export function leadAim(spec: GunSpec, ctx: GunContext, deltaT = 0): { dir: Vec3; flightS: number } {
  const m = muzzleWorld(spec, ctx.pos, ctx.q);
  const k = SHELL_DRAG_PER_M * atmosphere(m.z, deltaT).sigma;
  let tf = length(sub(ctx.targetPos, m)) / spec.muzzleMs;
  let u: Vec3 = { x: 0, y: 1, z: 0 };
  for (let i = 0; i < 8; i++) {
    const aim = add(add(ctx.targetPos, scale(ctx.targetVel, tf)), { x: 0, y: 0, z: 0.5 * G0 * tf * tf });
    const d = sub(aim, m);
    const r = length(d);
    // Speed at the muzzle that covers r in tf with drag: r = ln(1 + k v tf) / k.
    const vNeed = (Math.exp(k * r) - 1) / (k * tf);
    u = sub(scale(d, vNeed / r), ctx.vel);
    tf *= length(u) / spec.muzzleMs;
  }
  return { dir: normalize(u), flightS: tf };
}

const randBetween = (rng: Rng, a: number, b: number): number => a + (b - a) * rng.next();

/** Swing the barrels from `from` toward `to`: a servo lag (time constant `tau`) limited to `slewRadS`. Unit vectors in, unit vector out. */
export function slewToward(from: Vec3, to: Vec3, dt: number, slewRadS: number, tau: number): Vec3 {
  const ang = Math.acos(Math.max(-1, Math.min(1, dot(from, to))));
  if (ang < 1e-7) return to;
  const step = Math.min(ang * (1 - Math.exp(-dt / tau)), slewRadS * dt);
  const sinA = Math.sin(ang);
  if (sinA < 1e-6) return to;
  const t = step / ang;
  return normalize(add(scale(from, Math.sin((1 - t) * ang) / sinA), scale(to, Math.sin(t * ang) / sinA)));
}

/** A track that has been out for longer than this is lost, and the radar starts again. */
const COAST_LIMIT_S = 1;

/** One step of the gunner: decides whether to fire, and returns the shells leaving the barrels this step. */
export function stepGun(spec: GunSpec, gs: GunState, ctx: GunContext, dt: number, rng: Rng, deltaT = 0): GunStep {
  const out: GunStep = { shells: [], burstStarted: false, burstS: 0 };
  gs.firing = false;
  const able = ctx.crewAlive && gs.ammo > 0 && ctx.losClear;
  const g = spec.gunner;
  const tracked = able ? inField(spec, ctx, g.trackRangeM) : null;
  const aft = qRotate(ctx.q, { x: -1, y: 0, z: 0 });
  if (!tracked) {
    // The radar has lost him or he cannot fire: the barrels swing back to the stop, the burst ends, and after a second the track is gone.
    gs.coastS += dt;
    if (gs.coastS > COAST_LIMIT_S) {
      gs.trackS = 0;
      gs.lockNeedS = null;
      gs.estVel = null;
    }
    if (gs.point) gs.point = slewToward(gs.point, aft, dt, (g.slewDegS * Math.PI) / 180, g.servoTauS);
    if (gs.mode === 'burst') {
      gs.mode = 'pause';
      gs.modeS = randBetween(rng, spec.burst.pauseMinS, spec.burst.pauseMaxS);
    } else if (gs.mode === 'pause') gs.modeS -= dt;
    if (gs.mode === 'pause' && gs.modeS <= 0) gs.mode = 'idle';
    return out;
  }
  gs.coastS = 0;
  // A track that is already running when the state is first seen (a test sets `trackS`) starts with a solution and a good estimate.
  const fresh = gs.trackS <= 0;
  if (gs.lockNeedS === null) gs.lockNeedS = fresh ? randBetween(rng, g.lockMinS, g.lockMaxS) : 0;
  if (!gs.estVel) gs.estVel = fresh ? { ...ctx.vel } : { ...ctx.targetVel };
  gs.trackS += dt;
  // His fire-control computer smooths the jet's velocity, so a turn or a change of speed reaches his lead late.
  const kv = 1 - Math.exp(-dt / g.velTauS);
  gs.estVel = add(gs.estVel, scale(sub(ctx.targetVel, gs.estVel), kv));
  const aim = leadAim(spec, { ...ctx, targetVel: gs.estVel }, deltaT);
  if (!gs.point) gs.point = fresh ? aft : aim.dir;
  gs.point = slewToward(gs.point, aim.dir, dt, (g.slewDegS * Math.PI) / 180, g.servoTauS);

  // How fast the jet crosses his line of sight, as the turret sees it (milliradians a second): what he has to keep swinging for.
  const m = muzzleWorld(spec, ctx.pos, ctx.q);
  const d = sub(ctx.targetPos, m);
  const rel = sub(ctx.targetVel, ctx.vel);
  const range = length(d);
  const cross = length(sub(rel, scale(d, dot(rel, d) / (range * range))));
  const crossingMradS = (cross / range) * 1000;
  const lockedS = Math.max(0, gs.trackS - gs.lockNeedS);
  const settled = 1 - Math.exp(-lockedS / g.acquireS);
  const sigma = g.trackMrad + 20 * (1 - settled) + g.crossingGain * crossingMradS;
  // His aim error wanders (a smooth random walk that stays about `sigma`).
  const k = Math.exp(-dt / g.wanderS);
  const kick = sigma * Math.sqrt(1 - k * k);
  gs.biasX = gs.biasX * k + kick * rng.normal();
  gs.biasY = gs.biasY * k + kick * rng.normal();

  // He fires only with a firing solution, and only inside the engagement range.
  const canFire = gs.trackS >= gs.lockNeedS && range <= spec.engageRangeM;
  if (!canFire) {
    if (gs.mode === 'burst') {
      gs.mode = 'pause';
      gs.modeS = randBetween(rng, spec.burst.pauseMinS, spec.burst.pauseMaxS);
    }
    return out;
  }
  if (gs.mode === 'idle' || gs.mode === 'pause') {
    gs.modeS -= dt;
    if (gs.mode === 'idle' || gs.modeS <= 0) {
      gs.mode = 'burst';
      gs.modeS = randBetween(rng, spec.burst.minS, spec.burst.maxS);
      out.burstStarted = true;
      out.burstS = gs.modeS;
    }
  }
  if (gs.mode === 'burst') {
    gs.modeS -= dt;
    gs.firing = true;
    gs.roundsOwed += ((spec.barrels * spec.roundsPerMinPerBarrel) / 60) * dt;
    // The barrels point where the servo has got them to, not where the computer wants them: two directions across that line for the aim error and the scatter.
    const bore = gs.point;
    const up: Vec3 = Math.abs(bore.z) < 0.95 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
    const a = normalize({ x: bore.y * up.z - bore.z * up.y, y: bore.z * up.x - bore.x * up.z, z: bore.x * up.y - bore.y * up.x });
    const b = { x: bore.y * a.z - bore.z * a.y, y: bore.z * a.x - bore.x * a.z, z: bore.x * a.y - bore.y * a.x };
    while (gs.roundsOwed >= 1 && gs.ammo > 0) {
      gs.roundsOwed -= 1;
      gs.ammo -= 1;
      gs.shot += 1;
      const ex = (gs.biasX + g.dispersionMrad * rng.normal()) * 1e-3;
      const ey = (gs.biasY + g.dispersionMrad * rng.normal()) * 1e-3;
      const dir = normalize(add(bore, add(scale(a, ex), scale(b, ey))));
      const vel = add(ctx.vel, scale(dir, spec.muzzleMs));
      out.shells.push({
        pos: { ...m }, prevPos: { ...m }, vel, ageS: 0,
        tracer: spec.tracerEvery > 0 && gs.shot % spec.tracerEvery === 0,
        incendiary: spec.incendiaryEvery > 0 && gs.shot % spec.incendiaryEvery === 0,
        by: '',
      });
    }
    if (gs.modeS <= 0) {
      gs.mode = 'pause';
      gs.modeS = randBetween(rng, spec.burst.pauseMinS, spec.burst.pauseMaxS);
    }
  }
  return out;
}

/** Fly a shell for `dt`: altitude-scaled drag against the moving airmass (wind) and gravity. */
export function stepShell(s: Shell, dt: number, wind: Vec3 = { x: 0, y: 0, z: 0 }, deltaT = 0): void {
  s.prevPos = { ...s.pos };
  const air = atmosphere(s.pos.z, deltaT);
  const rx = s.vel.x - wind.x;
  const ry = s.vel.y - wind.y;
  const rz = s.vel.z - wind.z;
  const v = Math.hypot(rx, ry, rz);
  const drag = SHELL_DRAG_PER_M * air.sigma * v;
  s.vel = { x: s.vel.x - drag * rx * dt, y: s.vel.y - drag * ry * dt, z: s.vel.z - (G0 + drag * rz) * dt };
  s.pos = add(s.pos, scale(s.vel, dt));
  s.ageS += dt;
}

/** Where a segment from `a` to `b` first enters a box (the fraction along it), or null. Slab method. */
export function segmentEntersBox(a: Vec3, b: Vec3, box: [Vec3Tuple, Vec3Tuple]): number | null {
  let t0 = 0;
  let t1 = 1;
  const lo = [Math.min(box[0][0], box[1][0]), Math.min(box[0][1], box[1][1]), Math.min(box[0][2], box[1][2])];
  const hi = [Math.max(box[0][0], box[1][0]), Math.max(box[0][1], box[1][1]), Math.max(box[0][2], box[1][2])];
  const pa = [a.x, a.y, a.z];
  const dv = [b.x - a.x, b.y - a.y, b.z - a.z];
  for (let i = 0; i < 3; i++) {
    if (Math.abs(dv[i]!) < 1e-12) {
      if (pa[i]! < lo[i]! || pa[i]! > hi[i]!) return null;
      continue;
    }
    let ta = (lo[i]! - pa[i]!) / dv[i]!;
    let tb = (hi[i]! - pa[i]!) / dv[i]!;
    if (ta > tb) [ta, tb] = [tb, ta];
    t0 = Math.max(t0, ta);
    t1 = Math.min(t1, tb);
    if (t0 > t1) return null;
  }
  return t0;
}

/** The first box of the jet a segment (in the jet's body axes) goes into: the part and how far along the segment. */
export function firstPartHit(dmg: DamageSpec, a: Vec3, b: Vec3): { part: DamagePart; t: number } | null {
  let best: { part: DamagePart; t: number } | null = null;
  for (const p of dmg.parts) {
    const t = segmentEntersBox(a, b, p.box);
    if (t !== null && (best === null || t < best.t)) best = { part: p, t };
  }
  return best;
}

const SYSTEM_KINDS = new Set(['engine', 'fuel', 'crew', 'hydraulic', 'avionics', 'sensor']);

/**
 * What a shell that bursts at `entry` (body axes), going along `dir` at `relSpeed` m/s relative to the jet, does: points from its explosive and
 * its energy, shared among the parts within reach of the burst (a system inside the skin counts double). Returns the points given to each part.
 */
export function shellDamage(gun: GunSpec, dmg: DamageSpec, entry: Vec3, dir: Vec3, relSpeed: number): Array<{ partId: string; points: number }> {
  const keKj = (0.5 * gun.shellKg * relSpeed * relSpeed) / 1000;
  const total = gun.damage.hePoints + gun.damage.pointsPerKj * keKj;
  const burst = add(entry, scale(dir, gun.damage.burstDepthM));
  const near: Array<{ id: string; w: number }> = [];
  for (const p of dmg.parts) {
    const dist = boxDistance(p.box, burst);
    if (dist > gun.damage.reachM) continue;
    near.push({ id: p.id, w: (SYSTEM_KINDS.has(p.kind) ? 2 : 1) * (1 - 0.5 * (dist / gun.damage.reachM)) });
  }
  if (near.length === 0) return [];
  const sum = near.reduce((a, n) => a + n.w, 0);
  return near.map((n) => ({ partId: n.id, points: (total * n.w) / sum })).sort((a, b) => b.points - a.points);
}

/** Convenience for tests and the engagement: apply a shell's damage to a state; returns the part hits. */
export function applyShell(gun: GunSpec, dmg: DamageSpec, st: DamageState, entry: Vec3, dir: Vec3, relSpeed: number, incendiary: boolean, rng: Rng): PartHit[] {
  const out: PartHit[] = [];
  for (const g of shellDamage(gun, dmg, entry, dir, relSpeed)) {
    const h = applyDirectHit(dmg, st, g.partId, g.points, rng, incendiary);
    if (h) out.push(h);
  }
  return out;
}

/** The jet's position, velocity and attitude at one moment. */
export interface JetPose {
  pos: Vec3;
  vel: Vec3;
  q: Quat;
}

export interface ShellStrike {
  part: DamagePart;
  /** Where the shell went in, and its direction, in the jet's body axes; and how fast it was going relative to the jet. */
  entryBody: Vec3;
  dirBody: Vec3;
  relSpeed: number;
}

/**
 * Did the shell, in its last step, go into the jet? The segment from where it was to where it is is taken in the jet's own axes (the jet
 * moved too, so each end uses the pose from its own moment) and tested against every damage box; the first box entered counts.
 */
export function shellVsJet(shell: Shell, prev: JetPose, now: JetPose, dmg: DamageSpec): ShellStrike | null {
  const a = qRotateInv(prev.q, sub(shell.prevPos, prev.pos));
  const b = qRotateInv(now.q, sub(shell.pos, now.pos));
  const hit = firstPartHit(dmg, a, b);
  if (!hit) return null;
  const seg = sub(b, a);
  const len = length(seg);
  if (len < 1e-9) return null;
  return {
    part: hit.part,
    entryBody: add(a, scale(seg, hit.t)),
    dirBody: scale(seg, 1 / len),
    relSpeed: length(sub(shell.vel, now.vel)),
  };
}

/**
 * Computes a radar-ranged Lead Computing Optical Sight (LCOS) aim point in world axes for fixed nose guns,
 * accounting for altitude-scaled exponential shell drag (`SHELL_DRAG_PER_M`) and gravity drop. Returns null outside 40..2000 m.
 */
export function computeLcosAimPoint(
  shooterPos: Vec3,
  shooterVel: Vec3,
  targetPos: Vec3,
  targetVel: Vec3,
  muzzleMs = 1000,
  deltaT = 0,
): { pos: Vec3; tofS: number } | null {
  const rel = sub(targetPos, shooterPos);
  const dist = length(rel);
  if (dist < 40 || dist > 2_000) return null;
  const k = SHELL_DRAG_PER_M * atmosphere(Math.max(0, 0.5 * (shooterPos.z + targetPos.z)), deltaT).sigma;
  const shooterFwdSpeed = dot(shooterVel, scale(rel, 1 / dist));
  let aimDist = dist;
  let tofS = dist / Math.max(250, muzzleMs + shooterFwdSpeed);
  for (let i = 0; i < 3; i++) {
    const expTerm = k * aimDist;
    const avgMuzzle = expTerm > 1e-4 ? muzzleMs * ((1 - Math.exp(-expTerm)) / expTerm) : muzzleMs;
    const effSpeed = Math.max(240, avgMuzzle + shooterFwdSpeed * 0.85);
    tofS = aimDist / effSpeed;
    const leadPos: Vec3 = {
      x: targetPos.x + (targetVel.x - shooterVel.x) * tofS,
      y: targetPos.y + (targetVel.y - shooterVel.y) * tofS,
      z: targetPos.z + (targetVel.z - shooterVel.z) * tofS + 0.5 * G0 * tofS * tofS,
    };
    aimDist = Math.max(40, length(sub(leadPos, shooterPos)));
  }
  return {
    pos: {
      x: targetPos.x + (targetVel.x - shooterVel.x) * tofS,
      y: targetPos.y + (targetVel.y - shooterVel.y) * tofS,
      z: targetPos.z + (targetVel.z - shooterVel.z) * tofS + 0.5 * G0 * tofS * tofS,
    },
    tofS,
  };
}
