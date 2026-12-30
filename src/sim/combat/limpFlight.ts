import { atmosphere } from '../atmosphere';
import { attitudeFromEuler, eulerFromQuat } from '../attitude';
import { G0, type Quat, type Vec3 } from '../vec';
import { liftImbalance, type AirframeFx } from './airframeFx';

// Build D1: how a damaged aircraft that is still flying flies when nobody is flying it well. A target on its racetrack follows an exact
// path; once a wing, the tail or the fin is badly hurt it leaves the track and flies this simple model instead, which has the right
// tendencies: it sinks if it lost lift, rolls toward the hurt wing, falls off in a spiral, slows if the engines are hurt, and the nose drops
// if the tailplanes are gone. It is a point mass with a bank angle (three degrees of freedom), steady and cheap, not a flight model.
// All the strengths here are estimates, tuned by the tests in tests/damage-limp.test.ts.

export interface LimpState {
  pos: Vec3;
  /** Direction of flight, radians (0 = north, clockwise). */
  heading: number;
  /** Flight path angle, radians (positive climbing). */
  gamma: number;
  /** Bank, radians (positive: right wing down). */
  bank: number;
  /** True airspeed, m/s. */
  v: number;
  /** The speed and air density it was flying at when it was hurt: lift and drag are measured against these. */
  v0: number;
  rho0: number;
  timeS: number;
}

export interface LimpParams {
  /** Lift over drag in cruise (a Bear: about 14). */
  liftToDrag: number;
  /** Largest bank, radians. */
  maxBankRad: number;
  /** Fastest roll, radians a second. */
  rollRateRadS: number;
  /** The aircraft's mass, kilograms (for the drag of ragged panels). */
  massKg: number;
}

export const LIMP_DEFAULTS: LimpParams = { liftToDrag: 14, maxBankRad: 1.4, rollRateRadS: 0.25, massKg: 150000 };

/** Seconds a bank takes to settle toward where the lift imbalance wants it. */
const BANK_TAU_S = 2.5;
/** Bank per unit of lift imbalance (left minus right, halved) at full roll authority. Half a wing lost banks it about 45 degrees. */
const BANK_PER_IMBALANCE = 3.2;
/** Nose-down rate (rad/s) with no tailplane left, and the heading wander (rad/s) with no fin. */
const PITCH_LOSS_RATE = 0.06;
const YAW_WANDER_RATE = 0.03;

export function startLimp(pos: Vec3, vel: Vec3, q: Quat): LimpState {
  const hs = Math.hypot(vel.x, vel.y);
  const v = Math.hypot(vel.x, vel.y, vel.z);
  return {
    pos: { ...pos },
    heading: Math.atan2(vel.x, vel.y),
    gamma: Math.atan2(vel.z, Math.max(hs, 1e-6)),
    bank: eulerFromQuat(q).roll,
    v,
    v0: v,
    rho0: atmosphere(pos.z).density,
    timeS: 0,
  };
}

/** Does this damage make the aircraft leave its racetrack? A wing badly hurt or lopsided, no tail or fin to speak of, or total engine loss. */
export function needsLimp(fx: AirframeFx): boolean {
  const allEnginesOut = fx.thrust.length > 0 && fx.thrust.every((t) => t <= 0);
  return allEnginesOut || (fx.liftLeft + fx.liftRight) / 2 < 0.9 || Math.abs(liftImbalance(fx)) > 0.04 || fx.pitch < 0.3 || fx.yaw < 0.2 || fx.roll < 0.3;
}

export function stepLimp(s: LimpState, fx: AirframeFx, dt: number, p: LimpParams = LIMP_DEFAULTS): { pos: Vec3; vel: Vec3; q: Quat; mach: number } {
  const air = atmosphere(s.pos.z);
  const v = Math.max(s.v, 30);
  const vr2 = (v * v) / (s.v0 * s.v0) * (air.density / s.rho0);
  const lf = (fx.liftLeft + fx.liftRight) / 2;
  // Lift in units of weight: what the wings carry at this speed and air, less what was lost.
  const lift = lf * vr2;
  // Bank follows the lift imbalance: the wing that carries less drops.
  const target = Math.max(-p.maxBankRad, Math.min(p.maxBankRad, (liftImbalance(fx) * BANK_PER_IMBALANCE) / Math.max(fx.roll, 0.25)));
  const dBank = Math.max(-p.rollRateRadS * dt, Math.min(p.rollRateRadS * dt, ((target - s.bank) / BANK_TAU_S) * dt));
  s.bank += dBank;
  const cg = Math.cos(s.gamma);
  const wander = (1 - fx.yaw) * YAW_WANDER_RATE * Math.sin(0.4 * s.timeS + 1.3);
  // Total thrust loss causes the aircraft to pitch into a steady nose-down glide even with intact tailplanes
  const thrust = fx.thrust.length > 0 ? fx.thrust.reduce((a, b) => a + b, 0) / fx.thrust.length : 1;
  const pitchDrop = (1 - fx.pitch) * PITCH_LOSS_RATE + (thrust <= 0 ? 0.012 : 0);
  s.gamma += ((G0 / v) * (lift * Math.cos(s.bank) - cg) - pitchDrop) * dt;
  s.gamma = Math.max(-1.45, Math.min(0.5, s.gamma));
  s.heading += ((G0 / v) * (lift * Math.sin(s.bank)) / Math.max(cg, 0.2) + wander) * dt;
  // Speed: thrust against drag (equal at cruise), less the drag of ragged panels, and gravity along the path.
  const dragG = (1 / p.liftToDrag) * vr2 + (0.5 * air.density * v * v * fx.dragM2) / (p.massKg * G0);
  s.v = Math.max(30, v + G0 * ((thrust / p.liftToDrag) - dragG - Math.sin(s.gamma)) * dt);
  s.timeS += dt;
  const hv = s.v * Math.cos(s.gamma);
  const vel = { x: Math.sin(s.heading) * hv, y: Math.cos(s.heading) * hv, z: Math.sin(s.gamma) * s.v };
  s.pos = { x: s.pos.x + vel.x * dt, y: s.pos.y + vel.y * dt, z: s.pos.z + vel.z * dt };
  return { pos: s.pos, vel, q: attitudeFromEuler(s.heading, s.gamma, s.bank), mach: s.v / air.soundSpeed };
}
