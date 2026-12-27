import type { AircraftSpec } from './aircraft';
import { DEG, clamp, lerp, smoothstep } from './vec';

// What a slim delta does near and past the stall: it shakes, rocks its wings, and if it is slipping sideways or rolling at
// that moment the nose slices round into a spin. A straight pull with the wings steady only mushes. Letting go of the stick
// lowers the nose, the air takes hold again and the spin stops. Only aircraft with `aero.highAlpha` do this. Pure and
// repeatable: no random numbers.

export interface DepartureState {
  /** How far into a spin, -1 (nose left) to 1 (nose right). */
  spin: number;
}

export const createDeparture = (): DepartureState => ({ spin: 0 });

const ROCK_HZ = 0.55;
const ROCK_ROLL = 0.012;
/** At full loss the fin pushes the wrong way, by this share of its normal strength. */
const REVERSAL = 0.15;
/** Rolling with the ailerons drags the nose the other way. */
const ADVERSE_YAW = 0.05;
/** With the stick let go the fin keeps some of its hold, and the swing is slowed (yaw moment coefficient per rad/s). */
const LET_GO = 0.2;
const SPIN_BRAKE = 0.16;
/** Holds a spin near its settled rate, yaw moment coefficient per rad/s of excess. */
const OVER_RATE = 0.5;
const SPIN_YAW = 0.06;
const SPIN_ALPHA = 38 * DEG;
const NOSE_DOWN = 4;
/** Stick further back than this holds the spin in. */
const HOLDS_SPIN = 0.3;

/**
 * How much hold on the airflow is lost, 0..1. What counts is the whole angle to the airflow, up and sideways: rolling while
 * pulling turns angle of attack into sideslip. `stallScale` is below 1 with ice on the wing, so everything comes earlier.
 */
export function gripLost(spec: AircraftSpec, alpha: number, beta: number, stallScale: number): number {
  const h = spec.aero.highAlpha;
  if (!h) return 0;
  const whole = Math.acos(clamp(Math.cos(alpha) * Math.cos(beta), -1, 1));
  return smoothstep(h.departDeg[0] * DEG, h.departDeg[1] * DEG, whole / stallScale);
}

/** Transonic shock-wave buffet across M0.92..1.08, peaking near M0.99 when dynamic pressure is high. */
export function transonicBuffet(mach: number, qbar: number): number {
  if (mach <= 0.91 || mach >= 1.09) return 0;
  const u = (mach - 0.99) / 0.08;
  const bell = Math.max(0, 1 - u * u);
  return 0.36 * bell * bell * smoothstep(3500, 16000, qbar);
}

/** Shaking of the airframe, 0..1: high-AoA stall buffet combined with transonic shock buffet. */
export function buffetLevel(spec: AircraftSpec, alpha: number, stallScale: number, qbar: number, mach = 0): number {
  const tBuf = transonicBuffet(mach, qbar);
  const h = spec.aero.highAlpha;
  if (!h) return tBuf;
  const [from, to] = h.buffetDeg;
  const aoaBuf = clamp((Math.abs(alpha) / DEG / stallScale - from) / (to - from), 0, 1) * smoothstep(800, 3500, qbar);
  return Math.max(aoaBuf, tBuf);
}

/** How hard the pilot is holding the aircraft in it, 0..1. The guarded flight computer never lets the stick do that. */
export const pullForDeparture = (input: { pitch: number; assist: boolean; fullEnvelope?: boolean }): number => (input.assist && !input.fullEnvelope ? 0 : input.pitch);

export interface DepartureMoments {
  /** Roll, pitch and yaw moment coefficients to add, and what is left of the ailerons and rudder. */
  cl: number;
  cm: number;
  cn: number;
}

export function departureMoments(
  spec: AircraftSpec,
  st: DepartureState,
  a: { alpha: number; beta: number; r: number; pull: number; aileron: number; rudder: number; cnBeta: number; time: number; stallScale: number },
): DepartureMoments {
  const h = spec.aero.highAlpha;
  const lost = gripLost(spec, a.alpha, a.beta, a.stallScale);
  if (!h || lost <= 0) return { cl: 0, cm: 0, cn: 0 };
  const spinRate = h.spinRateDegPerS * DEG;
  const size = Math.abs(st.spin);
  const held = smoothstep(0.1, HOLDS_SPIN, a.pull);
  return {
    cl: ROCK_ROLL * lost * (1 - size) * Math.sin(2 * Math.PI * ROCK_HZ * a.time) - 0.5 * lost * spec.aero.clDeltaAPerRad * a.aileron,
    // Rolling and yawing together throw the nose up; past the angle a spin settles at, the tail pushes it down again.
    cm: h.spinPitchUp * size * lost - NOSE_DOWN * Math.max(0, a.alpha - SPIN_ALPHA),
    cn:
      -lerp(LET_GO, 1 + REVERSAL, held) * lost * a.cnBeta * a.beta -
      SPIN_BRAKE * lost * (1 - held) * a.r -
      OVER_RATE * lost * Math.sign(a.r) * Math.max(0, Math.abs(a.r) - spinRate) -
      0.6 * lost * spec.aero.cnDeltaRPerRad * a.rudder -
      ADVERSE_YAW * lost * a.aileron +
      SPIN_YAW * lost * (st.spin - (size * a.r) / spinRate),
  };
}

/**
 * A spin builds while the nose swings fast with the grip lost and the stick is back. It dies away quickly once the grip is
 * back, and slowly (more slowly when heavy) once the stick is let go.
 */
export function stepDeparture(
  spec: AircraftSpec,
  st: DepartureState,
  now: { alpha: number; beta: number; r: number; pull: number; stallScale: number; massRatio: number; onGround: boolean },
  dt: number,
): DepartureState {
  if (!spec.aero.highAlpha) return st;
  const lost = now.onGround ? 0 : gripLost(spec, now.alpha, now.beta, now.stallScale);
  const held = now.pull > HOLDS_SPIN;
  const swinging = lost > 0.4 && Math.abs(now.r) > 14 * DEG;
  const target = held && (swinging || (Math.abs(st.spin) > 0.3 && lost > 0.4)) ? Math.sign(swinging ? now.r : st.spin) : 0;
  const tau = target !== 0 ? 1 : lost > 0.4 ? 2.2 * now.massRatio ** 2 : 0.5;
  const spin = st.spin + (target - st.spin) * (1 - Math.exp(-dt / tau));
  return { spin: Math.abs(spin) < 0.005 ? 0 : spin };
}
