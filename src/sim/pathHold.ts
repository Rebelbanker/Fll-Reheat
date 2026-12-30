import type { AircraftSpec } from './aircraft';
import { liftCoefficient } from './aero';
import { holdLoadFactor, type ControlInput } from './controls';
import type { SimState } from './sim';
import { DEG, G0, clamp, smoothstep } from './vec';

// Automatic trim for the player: let go of the stick and the aircraft keeps the climb angle and the bank it was left in.
//
// The flight control system on its own only holds a load factor, so every small error (a speed change, a flap change, a gust) stayed in
// the flight path and the nose wandered. This remembers the climb angle and the bank and steers back to them. It never levels the wings or
// the nose by itself (Alex, 2026-12-22: "don't self-level"). It asks for a load factor and a roll rate through the ordinary control
// input, so the g limits and the angle-of-attack limiter still have the last word.

/** Stick movement that counts as the pilot flying. */
const STICK_DEADBAND = 0.01;
/** Past this bank the climb angle is not held (the nose drops unless the pilot pulls); it is picked up again below RESUME_BANK. */
const RELEASE_BANK = 66 * DEG;
const RESUME_BANK = 62 * DEG;
/** Near the vertical a bank angle means nothing. */
const MAX_CLIMB = 70 * DEG;
/** How fast the climb angle and the bank are steered back, per second. */
const CLIMB_GAIN = 0.9;
const BANK_GAIN = 1.4;
const BANK_TRIM_GAIN = 0.5;
/** Largest correction, in g, and in roll rate. */
const MAX_G_CORRECTION = 0.7;
const MAX_ROLL_CORRECTION = 12 * DEG;
/** Hands off, the wing is worked no closer than this to the angle-of-attack limit: too slow to hold height, the nose sinks gently. */
const ALPHA_RESERVE = 4 * DEG;
/** Wait at most this long for the nose to settle after the stick is centred. */
const SETTLE_S = 0.7;

export interface PathHoldAxes {
  /** Something else (height hold, terrain following) is flying the climb angle. */
  climbTaken: boolean;
  /** Something else (heading, route or wings-level hold) is flying the bank. */
  bankTaken: boolean;
}

const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

export class PathHold {
  /** The climb angle being held, radians, or null. */
  climb: number | null = null;
  /** The bank being held, radians, or null. */
  bank: number | null = null;
  /** True while the aircraft is too slow to hold the climb angle it was left in. */
  tooSlow = false;
  private pitchFree = 0;
  private rollFree = 0;
  private bankTrim = 0;

  reset(): void {
    this.climb = null;
    this.bank = null;
    this.tooSlow = false;
    this.pitchFree = 0;
    this.rollFree = 0;
    this.bankTrim = 0;
  }

  step(state: SimState, spec: AircraftSpec, input: ControlInput, taken: PathHoldAxes, dt: number): ControlInput {
    const d = state.data;
    const as = spec.assist;
    const spinning = Math.abs(state.departure.spin) > 0.1;
    if (!input.assist || spinning || state.crashed || d.weightOnWheels || state.airTime < 1.5 || d.tas < as.fullAuthorityMs) {
      this.reset();
      return input;
    }
    const out: ControlInput = { ...input };
    const steep = Math.abs(d.gamma) > MAX_CLIMB;

    // ---- Climb angle ----
    this.tooSlow = false;
    const hands = Math.abs(input.pitch) > STICK_DEADBAND || input.nzCommand !== undefined;
    this.pitchFree = hands ? 0 : this.pitchFree + dt;
    const bankLimit = this.climb === null ? RESUME_BANK : RELEASE_BANK;
    if (hands || taken.climbTaken || steep || Math.abs(d.roll) > bankLimit) {
      this.climb = null;
    } else {
      const nRef = holdLoadFactor(d.roll, d.gamma);
      if (this.climb === null && (this.pitchFree >= SETTLE_S || Math.abs(d.nz - nRef) < 0.08)) this.climb = d.gamma;
      if (this.climb !== null) {
        const V = Math.max(d.tas, 40);
        const correction = (CLIMB_GAIN * V * (this.climb - d.gamma)) / (G0 * Math.max(Math.cos(d.roll), 0.4));
        const wanted = nRef + clamp(correction, -MAX_G_CORRECTION, MAX_G_CORRECTION);
        // What the wing gives with some angle of attack in hand.
        const alpha = as.alphaLimitDeg * DEG - ALPHA_RESERVE;
        const lift = liftCoefficient(spec, d.mach, alpha, state.flapPos, 1, d.flapBlow) * d.qbar * spec.geometry.wingAreaM2;
        const available = (lift + d.thrustN * Math.sin(alpha)) / (d.massKg * G0);
        this.tooSlow = nRef > available;
        out.nzCommand = Math.min(wanted, available);
      }
    }

    // ---- Bank ----
    const rolling = Math.abs(input.roll) > STICK_DEADBAND || Math.abs(input.yaw) > 0.05;
    this.rollFree = rolling ? 0 : this.rollFree + dt;
    if (rolling || taken.bankTaken || steep) {
      this.bank = null;
      if (taken.bankTaken) this.bankTrim = 0;
    } else {
      if (this.bank === null && (this.rollFree >= SETTLE_S || Math.abs(state.omega.x) < 2 * DEG)) this.bank = d.roll;
      if (this.bank !== null) {
        const error = wrap(this.bank - d.roll);
        // A steady push from uneven stores or a dead engine is trimmed out slowly.
        this.bankTrim = clamp(this.bankTrim + BANK_TRIM_GAIN * error * dt, -MAX_ROLL_CORRECTION, MAX_ROLL_CORRECTION);
        const rate = clamp(BANK_GAIN * error + this.bankTrim, -MAX_ROLL_CORRECTION, MAX_ROLL_CORRECTION);
        out.roll = (rate / (as.rollRateMaxDegPerS * DEG)) * smoothstep(0, 0.2, this.rollFree);
      }
    }
    return out;
  }
}
