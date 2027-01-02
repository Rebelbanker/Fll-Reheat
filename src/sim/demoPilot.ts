import { ControlInput, neutralInput } from './controls';
import type { Simulation } from './sim';
import { RunwaySpec, runwayCoords, runwayFrame } from './world';
import { DEG, clamp } from './vec';

// A scripted pilot. It is used by the tests, by `npm run report`, and by the on-screen demo mode (?demo=takeoff),
// so the same code that proves the flight model also shows it off.

export interface TakeoffPilotOptions {
  /** Rotate when the calibrated airspeed passes this (m/s). */
  rotateSpeedMs?: number;
  /** Pitch attitude to hold after rotation (degrees). */
  climbPitchDeg?: number;
  /** Above this height (m) the nose comes down to gather speed. */
  levelOffAglM?: number;
  /** Raise the gear above this height above ground (m). */
  gearUpAglM?: number;
  /** Take the flaps up above this calibrated airspeed (m/s). */
  flapsUpSpeedMs?: number;
  reverse?: boolean;
  /** Throttle lever for the take-off roll (1 = full reheat). */
  throttle?: number;
}

export interface TakeoffPilotLog {
  brakeReleaseTime: number;
  liftoffTime: number | null;
  liftoffDistanceM: number | null;
  liftoffSpeedMs: number | null;
  rotateTime: number | null;
  rotateSpeedMs: number | null;
}

/** Returns a controller for `run()`, plus a log filled in as the take-off happens. */
export function makeTakeoffPilot(
  runway: RunwaySpec,
  opts: TakeoffPilotOptions = {},
): { controller: (sim: Simulation) => ControlInput; log: TakeoffPilotLog } {
  const rw = runwayFrame(runway);
  const vr = opts.rotateSpeedMs ?? 72;
  const climbPitch = (opts.climbPitchDeg ?? 12) * DEG;
  const reverse = opts.reverse ?? false;
  const dirSign = reverse ? -1 : 1;
  const log: TakeoffPilotLog = {
    brakeReleaseTime: 0.5,
    liftoffTime: null,
    liftoffDistanceM: null,
    liftoffSpeedMs: null,
    rotateTime: null,
    rotateSpeedMs: null,
  };
  let startAlong: number | null = null;
  let rotating = false;
  let wasOnGround = true;

  const controller = (sim: Simulation): ControlInput => {
    const s = sim.state;
    const d = s.data;
    const here = runwayCoords(rw, s.pos.x, s.pos.y);
    if (startAlong === null) startAlong = here.along;
    const input = neutralInput();
    input.throttle = opts.throttle ?? 1;
    input.flapSetting = d.cas > (opts.flapsUpSpeedMs ?? 105) && d.altitudeAgl > 100 ? 0 : 1;
    input.gearDown = !(d.altitudeAgl > (opts.gearUpAglM ?? 60) && d.verticalSpeed > 2);
    input.parkingBrake = s.time < log.brakeReleaseTime;

    // Steer to stay on the centreline: aim for the centreline with a heading correction.
    const across = here.across * dirSign;
    const rwHeading = reverse ? rw.heading + Math.PI : rw.heading;
    let headingErr = rwHeading - d.heading;
    while (headingErr > Math.PI) headingErr -= 2 * Math.PI;
    while (headingErr < -Math.PI) headingErr += 2 * Math.PI;
    if (d.weightOnWheels) {
      input.yaw = clamp(headingErr * 2.5 + across * 0.025 - s.omega.z * 0.5, -1, 1);
    } else {
      // In the air: hold the runway heading with the roll stick (wings level otherwise).
      const bankCmd = clamp(headingErr * 1.2, -0.2, 0.2);
      input.roll = clamp((bankCmd - d.roll) * 1.5 - s.omega.x * 0.3, -1, 1);
      input.yaw = 0;
    }

    // Rotate at the rotation speed, then hold a pitch attitude.
    // A light jet can leave the ground before that speed: it needs its hands on the stick just the same.
    if (!rotating && (d.weightOnWheels ? d.cas >= vr : d.altitudeAgl > 4.5 && d.cas > vr * 0.7)) {
      rotating = true;
      log.rotateTime = s.time;
      log.rotateSpeedMs = d.cas;
    }
    if (rotating) {
      const target = d.weightOnWheels ? climbPitch : climbPitch * (d.altitudeAgl > (opts.levelOffAglM ?? Infinity) ? 0.35 : d.altitudeAgl > 300 ? 0.7 : 1);
      input.pitch = clamp((target - d.pitch) * 2.0 - s.omega.y * 0.4, -0.6, 0.7);
    }

    if (wasOnGround && !d.weightOnWheels && s.time > 1) {
      log.liftoffTime = s.time;
      log.liftoffSpeedMs = d.cas;
      log.liftoffDistanceM = Math.abs(here.along - (startAlong ?? 0));
    }
    wasOnGround = d.weightOnWheels;
    return input;
  };
  return { controller, log };
}
