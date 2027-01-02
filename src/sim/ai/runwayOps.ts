import { makeTakeoffPilot, type TakeoffPilotLog } from '../demoPilot';
import { registeredAircraftSpec } from '../aircraftRegistry';
import { attitudeFromEuler } from '../attitude';
import { ControlInput, holdLoadFactor, neutralInput } from '../controls';
import type { Simulation } from '../sim';
import { DEG, clamp, type Quat, type Vec3 } from '../vec';
import { runwayCoords, runwayFrame, type RunwayFrame, type RunwaySpec } from '../world';
import { windFavouredDirection } from '../scenario';
import { stepHelo, type HeloState, type rotorOf } from '../combat/heloFlight';
import { flyHands, newHands, stallSpeedMs, type GroundFn, type HandsState } from './hands';

export const VISUAL_BASE_OPS_RANGE_M = 30_000;
export const QRA_VISUAL_SCRAMBLE_RANGE_M = 28_000;

export interface AiRunwayRef {
  airfieldId: string;
  name: string;
  faction: 'nato' | 'soviet';
  operational: boolean;
  runway: RunwaySpec;
}

const wrapPi = (a: number): number => {
  let r = a;
  while (r > Math.PI) r -= Math.PI * 2;
  while (r < -Math.PI) r += Math.PI * 2;
  return r;
};

const STALE_ATC_CLAIM_S = 6;

/** Lightweight single-runway ATC traffic tracker preventing AI double-landings and player runway conflicts. */
export class AtcTrafficBoard {
  private readonly occupants = new Map<string, { actorId: string; phase: 'final' | 'runway'; updatedAtS: number }>();

  private prune(timeS: number): void {
    for (const [af, occ] of this.occupants) {
      if (timeS - occ.updatedAtS > STALE_ATC_CLAIM_S) this.occupants.delete(af);
    }
  }

  claim(airfieldId: string, actorId: string, phase: 'final' | 'runway', timeS: number): void {
    this.prune(timeS);
    this.occupants.set(airfieldId, { actorId, phase, updatedAtS: timeS });
  }

  release(actorId: string): void {
    for (const [af, occ] of this.occupants) {
      if (occ.actorId === actorId) this.occupants.delete(af);
    }
  }

  isRunwayClear(
    airfieldId: string,
    actorId: string,
    timeS: number,
    extraTrafficPos?: Vec3 | null,
    rw?: RunwayFrame,
  ): boolean {
    this.prune(timeS);
    const occ = this.occupants.get(airfieldId);
    if (occ && occ.actorId !== actorId) return false;
    if (extraTrafficPos && rw) {
      const c = runwayCoords(rw, extraTrafficPos.x, extraTrafficPos.y);
      const minZ = Math.min(rw.z0, rw.z1);
      if (
        c.along >= -1_600
        && c.along <= rw.length + 1_600
        && Math.abs(c.across) <= Math.max(120, rw.spec.widthM * 2)
        && Math.abs(extraTrafficPos.z - minZ) <= 180
      ) {
        return false;
      }
    }
    return true;
  }

  occupantOf(airfieldId: string, timeS: number): { actorId: string; phase: 'final' | 'runway' } | null {
    this.prune(timeS);
    const occ = this.occupants.get(airfieldId);
    return occ ? { actorId: occ.actorId, phase: occ.phase } : null;
  }
}

export interface WingmanTakeoffController {
  readonly log: TakeoffPilotLog;
  releaseNow(): void;
  step(sim: Simulation): ControlInput;
  isHandoverReady(sim: Simulation): boolean;
}

/**
 * 6-DOF runway takeoff controller for the AI wingman: holds brakes on the runway until `releaseNow()` (when the leader rolls)
 * or `releaseAtS`, tracks centreline, rotates smoothly, raises gear/flaps cleanly, and signals climbout handover.
 */
export function createWingmanTakeoffController(
  runway: RunwaySpec,
  opts: { reverse?: boolean; rotateSpeedMs: number; releaseAtS?: number; climbAltAglM?: number } = { rotateSpeedMs: 78 },
): WingmanTakeoffController {
  const handoverAgl = opts.climbAltAglM ?? 150;
  const { controller, log } = makeTakeoffPilot(runway, {
    reverse: opts.reverse,
    levelOffAglM: handoverAgl + 60,
    rotateSpeedMs: opts.rotateSpeedMs,
    climbPitchDeg: 11,
    gearUpAglM: 55,
    flapsUpSpeedMs: Math.max(102, opts.rotateSpeedMs * 1.2),
    throttle: 1,
  });
  let releasedAt: number | null = opts.releaseAtS ?? null;

  return {
    log,
    releaseNow() {
      if (releasedAt === null) releasedAt = 0;
    },
    step(sim: Simulation): ControlInput {
      if (releasedAt === null) {
        const hold: ControlInput = { ...neutralInput(), throttle: 0.12, parkingBrake: true, flapSetting: 1, gearDown: true };
        return hold;
      }
      if (log.brakeReleaseTime < releasedAt) log.brakeReleaseTime = releasedAt;
      if (sim.state.time < releasedAt) {
        return { ...neutralInput(), throttle: 0.2, parkingBrake: true, flapSetting: 1, gearDown: true };
      }
      log.brakeReleaseTime = Math.min(log.brakeReleaseTime, releasedAt);
      return controller(sim);
    },
    isHandoverReady(sim: Simulation): boolean {
      const d = sim.state.data;
      if (d.weightOnWheels || d.tas < 110) return false;
      // A very heavy load gains speed slowly: well clear of the ground will do.
      return d.altitudeAgl >= 600 || (d.altitudeAgl >= handoverAgl && d.tas >= opts.rotateSpeedMs * 1.35);
    },
  };
}

export type AiLandingPhase = 'pattern' | 'final' | 'flare' | 'rollout' | 'go-around' | 'parked';

export interface AiLandingState {
  ref: AiRunwayRef;
  rw: RunwayFrame;
  reverse: boolean;
  dirSign: 1 | -1;
  rwHeading: number;
  phase: AiLandingPhase;
  hands: HandsState;
  speedI: number;
  goAroundS: number;
  holdDir: 1 | -1;
  /** Flying away from the runway to have room to turn onto the approach. */
  outbound?: boolean;
}

/** Construct a 6-DOF landing state machine aligned into the wind (or default runway direction). */
export function createAiLandingState(ref: AiRunwayRef, windFromDeg = 270, windMs = 0): AiLandingState {
  const rw = runwayFrame(ref.runway);
  const reverse = windMs > 0.5 ? windFavouredDirection(ref.runway, windFromDeg, windMs).reverse : false;
  const dirSign: 1 | -1 = reverse ? -1 : 1;
  const rwHeading = wrapPi(reverse ? rw.heading + Math.PI : rw.heading);
  return {
    ref,
    rw,
    reverse,
    dirSign,
    rwHeading,
    phase: 'pattern',
    hands: newHands(),
    speedI: 0.45,
    goAroundS: 0,
    holdDir: 1,
  };
}

function approachThreshold(st: { rw: RunwayFrame; reverse: boolean }): { x: number; y: number; z: number } {
  const { rw, reverse } = st;
  if (!reverse) return { x: rw.x0, y: rw.y0, z: rw.z0 };
  return { x: rw.x0 + rw.ux * rw.length, y: rw.y0 + rw.uy * rw.length, z: rw.z1 };
}

/**
 * Compute one stick/throttle/gear/flap/brake step for an AI aircraft flying an ILS pattern, 3-degree final approach,
 * flare, touchdown, and centreline-steered rollout to full stop (< 5 kt) on its real 6-DOF Simulation.
 */
export function stepAiLanding(
  sim: Simulation,
  st: AiLandingState,
  atc: AtcTrafficBoard,
  actorId: string,
  timeS: number,
  groundAt: GroundFn,
  dt: number,
  extraTrafficPos?: Vec3 | null,
): ControlInput {
  const s = sim.state;
  const d = s.data;
  const spec = sim.spec;
  const maxFlap = Math.max(0, spec.aero.flaps.length - 1);
  const maxGearMs = spec.limits.maxGearSpeedMs;
  const { rw, dirSign, rwHeading } = st;

  const thr = approachThreshold(st);
  const here = runwayCoords(rw, s.pos.x, s.pos.y);
  // Distance along the approach direction from the aircraft to a touchdown aimpoint 300 m past threshold.
  const aimAlong = st.reverse ? rw.length - 300 : 300;
  const distToAim = (aimAlong - here.along) * dirSign;
  const signedAcross = here.across * dirSign; // + = left of landing course
  const headingErr = wrapPi(rwHeading - d.heading);

  const stallApprox = stallSpeedMs(spec, Math.max(1000, d.massKg), Math.max(0, s.pos.z));
  const vFinal = clamp(stallApprox * 1.24, 72, maxGearMs * 0.84);
  const vPattern = clamp(stallApprox * 1.45, 92, maxGearMs * 0.92);

  if (st.phase === 'parked') {
    atc.release(actorId);
    return { ...neutralInput(), parkingBrake: true, throttle: 0, brake: 1, speedBrake: false, flapSetting: maxFlap, gearDown: true };
  }

  if (st.phase === 'pattern') {
    const uxApp = rw.ux * dirSign;
    const uyApp = rw.uy * dirSign;
    const iafX = thr.x - uxApp * 8_500;
    const iafY = thr.y - uyApp * 8_500;
    const iafZ = thr.z + 8_500 * Math.tan(3 * DEG) + 30;
    const distIaf = Math.hypot(iafX - s.pos.x, iafY - s.pos.y);
    const clear = atc.isRunwayClear(st.ref.airfieldId, actorId, timeS, extraTrafficPos, rw);

    if (distToAim > 3_500 && distToAim < 11_500 && Math.abs(signedAcross) < 1_100 && Math.abs(headingErr) < 40 * DEG) {
      if (clear) {
        atc.claim(st.ref.airfieldId, actorId, 'final', timeS);
        st.phase = 'final';
      } else {
        // Hold pattern abeam the IAF until runway/final clears.
        const lx = -uyApp * st.holdDir;
        const ly = uxApp * st.holdDir;
        const holdGoal = { x: iafX + lx * 3_500, y: iafY + ly * 3_500, z: iafZ + 120 };
        const inp = flyHands(sim, { aim: holdGoal, maxG: 3.0, speedMs: vPattern, power: 1, hard: false, floorM: 220 }, st.hands, groundAt, dt);
        inp.gearDown = false;
        inp.flapSetting = 0;
        return inp;
      }
    } else {
      // If coming from behind the threshold side, offset wide to avoid turning tightly inside 4 km.
      const onWrongSide = distToAim < 4_500;
      // At the start of the approach but pointing the wrong way: fly out along it first. Turning on the spot there only makes a circle
      // beside the centreline, round and round until the fuel is gone.
      if (!onWrongSide && distIaf < 5_000 && Math.abs(headingErr) >= 40 * DEG) st.outbound = true;
      if (onWrongSide || distToAim > 14_000) st.outbound = false;
      const lx = -uyApp * (signedAcross >= 0 ? 1 : -1);
      const ly = uxApp * (signedAcross >= 0 ? 1 : -1);
      const aim = onWrongSide
        ? { x: thr.x + lx * 5_500 - uxApp * 7_500, y: thr.y + ly * 5_500 - uyApp * 7_500, z: iafZ + 160 }
        : st.outbound
          ? { x: thr.x + lx * 3_000 - uxApp * 16_000, y: thr.y + ly * 3_000 - uyApp * 16_000, z: iafZ + 160 }
        : { x: iafX, y: iafY, z: distIaf > 12_000 ? thr.z + 1_100 : iafZ };
      const inp = flyHands(sim, { aim, maxG: 3.2, speedMs: vPattern, power: 1, hard: false, floorM: 200 }, st.hands, groundAt, dt);
      inp.gearDown = false;
      inp.flapSetting = distIaf < 3_500 && d.cas <= maxGearMs * 0.92 ? Math.min(1, maxFlap) : 0;
      return inp;
    }
  }

  if (st.phase === 'go-around') {
    st.goAroundS += dt;
    atc.release(actorId);
    const uxApp = rw.ux * dirSign;
    const uyApp = rw.uy * dirSign;
    const climbAim = { x: thr.x + uxApp * 10_000, y: thr.y + uyApp * 10_000, z: thr.z + 650 };
    const inp = flyHands(sim, { aim: climbAim, maxG: 3.5, speedMs: Math.max(vPattern, 125), power: 1.5, hard: false, floorM: 120 }, st.hands, groundAt, dt);
    inp.gearDown = false;
    inp.flapSetting = 0;
    inp.speedBrake = false;
    if (d.altitudeAgl > 400 && st.goAroundS > 16) {
      st.phase = 'pattern';
      st.goAroundS = 0;
    }
    return inp;
  }

  if (st.phase === 'final') {
    if (d.weightOnWheels) {
      atc.claim(st.ref.airfieldId, actorId, 'runway', timeS);
      st.phase = 'rollout';
    } else {
      const altDes = thr.z + Math.max(0, distToAim) * Math.tan(3 * DEG);
      const clear = atc.isRunwayClear(st.ref.airfieldId, actorId, timeS, extraTrafficPos, rw);
      if (distToAim < 2_200 && !clear) {
        st.phase = 'go-around';
        st.goAroundS = 0;
        return stepAiLanding(sim, st, atc, actorId, timeS, groundAt, dt, extraTrafficPos);
      }
      atc.claim(st.ref.airfieldId, actorId, 'final', timeS);
      if (distToAim < 1_100 && (Math.abs(signedAcross) > Math.max(85, rw.spec.widthM * 1.4) || s.pos.z - altDes > 75)) {
        st.phase = 'go-around';
        st.goAroundS = 0;
        return stepAiLanding(sim, st, atc, actorId, timeS, groundAt, dt, extraTrafficPos);
      }
      if (d.altitudeAgl <= Math.max(15, -s.vel.z * 3.5) && distToAim < 900) {
        st.phase = 'flare';
      } else {
        // Localizer: signedAcross > 0 = left of course -> intercept heading slightly right (+ headingErr)
        const locOffsetRad = clamp(signedAcross * 0.0022, -25 * DEG, 25 * DEG);
        const targetHdg = wrapPi(rwHeading + locOffsetRad);
        const hdgErr = wrapPi(targetHdg - d.heading);
        const bankDes = clamp(hdgErr * 1.45, -22 * DEG, 22 * DEG);
        const roll = clamp((bankDes - d.roll) * 2.2 - s.omega.x * 0.45, -1, 1);

        // 3-degree glideslope flight-path control via nzCommand
        const gammaDes = clamp(-3 * DEG + (altDes - s.pos.z) * 0.004, -7 * DEG, 3 * DEG);
        const holdNz = holdLoadFactor(d.roll, d.gamma);
        // The pull already being made counts too: a heavy aircraft answers slowly, and without it the nose hunts up and down all the way in.
        const nzCommand = clamp(holdNz + (gammaDes - d.gamma) * 5.2 - (d.nz - holdNz) * 0.9, 0.55, 2.2);

        const vErr = vFinal - d.tas;
        st.speedI = clamp(st.speedI + 0.015 * vErr * dt, 0.05, 0.92);
        const throttle = clamp(st.speedI + 0.035 * vErr, 0, spec.propulsion.militaryDetent);
        const speedBrake = d.tas > vFinal + 10;
        const dropGear = distToAim < 7_500 && d.tas <= maxGearMs * 0.96;
        const flaps = distToAim < 8_000 && d.tas <= maxGearMs * 0.98 ? maxFlap : 0;

        return {
          pitch: 0,
          roll,
          yaw: clamp(headingErr * 0.4, -0.25, 0.25),
          throttle,
          brake: 0,
          parkingBrake: false,
          gearDown: dropGear,
          flapSetting: flaps,
          speedBrake,
          assist: true,
          nzCommand,
        };
      }
    }
  }

  if (st.phase === 'flare') {
    if (d.weightOnWheels) {
      atc.claim(st.ref.airfieldId, actorId, 'runway', timeS);
      st.phase = 'rollout';
    } else if (distToAim < -1_100 && d.altitudeAgl > 6) {
      st.phase = 'go-around';
      st.goAroundS = 0;
      return stepAiLanding(sim, st, atc, actorId, timeS, groundAt, dt, extraTrafficPos);
    } else {
      const targetSink = -Math.min(1.6, Math.max(0.55, d.altitudeAgl * 0.14));
      const gammaDes = Math.asin(clamp(targetSink / Math.max(d.tas, 45), -0.25, 0.05));
      const holdNz = holdLoadFactor(d.roll, d.gamma);
      const nzCommand = clamp(holdNz + (gammaDes - d.gamma) * 6.5, 0.85, 1.45);
      const roll = clamp((-d.roll) * 2.5 - s.omega.x * 0.5, -1, 1);
      return {
        pitch: 0,
        roll,
        yaw: clamp(headingErr * 1.4 + signedAcross * 0.01, -0.35, 0.35),
        throttle: 0,
        brake: 0,
        parkingBrake: false,
        gearDown: true,
        flapSetting: maxFlap,
        speedBrake: d.tas > stallApprox * 1.15,
        assist: true,
        nzCommand,
      };
    }
  }

  // 'rollout': brake smoothly to full stop along runway centreline
  atc.claim(st.ref.airfieldId, actorId, 'runway', timeS);
  if (d.weightOnWheels && d.tas < 2.5) {
    st.phase = 'parked';
    atc.release(actorId);
    return { ...neutralInput(), parkingBrake: true, throttle: 0, brake: 1, speedBrake: false, flapSetting: maxFlap, gearDown: true };
  }
  return {
    pitch: clamp(-0.02 - d.pitch * 0.4, -0.15, 0.15),
    roll: clamp((-d.roll) * 1.2 - s.omega.x * 0.2, -0.4, 0.4),
    yaw: clamp(headingErr * 2.5 + signedAcross * 0.025 - s.omega.z * 0.5, -1, 1),
    throttle: 0,
    brake: d.weightOnWheels ? 0.78 : 0,
    parkingBrake: false,
    gearDown: true,
    flapSetting: maxFlap,
    speedBrake: d.tas > 12,
    assist: true,
  };
}

export interface AiTakeoffState {
  ref: AiRunwayRef;
  rw: RunwayFrame;
  reverse: boolean;
  runwayId: string;
  ctrl: WingmanTakeoffController;
  releaseAtS: number;
  startedAtS: number;
  cleared: boolean;
  isQra: boolean;
}

/** Construct a 6-DOF runway takeoff state controller (for visual-range QRA or staggered AI takeoffs). */
export function createAiTakeoffState(
  ref: AiRunwayRef,
  opts: { reverse?: boolean; rotateSpeedMs: number; releaseAtS: number; startedAtS: number; isQra?: boolean; climbAltAglM?: number },
): AiTakeoffState {
  const rw = runwayFrame(ref.runway);
  const reverse = Boolean(opts.reverse);
  const endIdx = reverse ? 1 : 0;
  const runwayId = ref.runway.ends[endIdx]?.id ?? ref.runway.id;
  const ctrl = createWingmanTakeoffController(ref.runway, {
    reverse,
    rotateSpeedMs: opts.rotateSpeedMs,
    climbAltAglM: opts.climbAltAglM ?? 160,
  });
  return {
    ref,
    rw,
    reverse,
    runwayId,
    ctrl,
    releaseAtS: opts.releaseAtS,
    startedAtS: opts.startedAtS,
    cleared: false,
    isQra: Boolean(opts.isQra),
  };
}

export type AiBaseTrafficPhase =
  | 'cruise'
  | 'approach'
  | 'final'
  | 'flare'
  | 'rollout'
  | 'turnaround'
  | 'go-around'
  | 'hold-short'
  | 'lineup'
  | 'takeoff-roll'
  | 'climbout';

export interface AiBaseTrafficState {
  ref: AiRunwayRef;
  rw: RunwayFrame;
  reverse: boolean;
  dirSign: 1 | -1;
  rwHeading: number;
  runwayId: string;
  gearLiftM: number;
  /** Size of its circuit against that of a jet (1). */
  circuit: number;
  vApproachMs: number;
  vRotateMs: number;
  vClimbMs: number;
  phase: AiBaseTrafficPhase;
  phaseTimeS: number;
  startDelayS: number;
  turnaroundDurS: number;
  alongM: number;
  acrossM: number;
  speedMs: number;
  headingRad: number;
  lastAtcNoticePhase: 'final' | 'go-around' | 'hold-short' | null;
  initialMode: 'arrival' | 'departure';
}

export function gearLiftMForAircraft(aircraftId: string): number {
  return registeredAircraftSpec(aircraftId)?.role?.gearLiftM ?? 2.2;
}

export function baseTrafficSpeeds(aircraftId: string): { vApproachMs: number; vRotateMs: number; vClimbMs: number } {
  const cat = registeredAircraftSpec(aircraftId)?.role?.category;
  if (cat === 'transport') {
    return { vApproachMs: 72, vRotateMs: 76, vClimbMs: 118 };
  }
  if (cat === 'turboprop-transport') {
    return { vApproachMs: 62, vRotateMs: 66, vClimbMs: 102 };
  }
  if (isHelo(aircraftId)) {
    return { vApproachMs: 32, vRotateMs: 26, vClimbMs: 45 };
  }
  return { vApproachMs: 70, vRotateMs: 74, vClimbMs: 115 };
}

const isHelo = (aircraftId: string): boolean => registeredAircraftSpec(aircraftId)?.role?.category?.endsWith('-helo') ?? false;

/** Construct a visual-range kinematic arrival/departure state machine for non-fighter transport/airlift aircraft. */
export function createAiBaseTrafficState(
  ref: AiRunwayRef,
  aircraftId: string,
  opts: { mode: 'arrival' | 'departure'; startDelayS?: number; windFromDeg?: number; windMs?: number; turnaroundDurS?: number },
): AiBaseTrafficState {
  const rw = runwayFrame(ref.runway);
  const reverse = (opts.windMs ?? 0) > 0.5
    ? windFavouredDirection(ref.runway, opts.windFromDeg ?? 270, opts.windMs ?? 0).reverse
    : false;
  const dirSign: 1 | -1 = reverse ? -1 : 1;
  const rwHeading = wrapPi(reverse ? rw.heading + Math.PI : rw.heading);
  const runwayId = ref.runway.ends[reverse ? 1 : 0]?.id ?? ref.runway.id;
  const speeds = baseTrafficSpeeds(aircraftId);
  const isDep = opts.mode === 'departure';
  return {
    ref,
    rw,
    reverse,
    dirSign,
    rwHeading,
    runwayId,
    gearLiftM: gearLiftMForAircraft(aircraftId),
    circuit: isHelo(aircraftId) ? 0.35 : 1,
    ...speeds,
    phase: isDep ? 'hold-short' : 'cruise',
    phaseTimeS: 0,
    startDelayS: opts.startDelayS ?? 0,
    turnaroundDurS: opts.turnaroundDurS ?? 90,
    alongM: 45,
    acrossM: 58,
    speedMs: 0,
    headingRad: isDep ? wrapPi(rwHeading + Math.PI * 0.5) : rwHeading,
    lastAtcNoticePhase: null,
    initialMode: opts.mode,
  };
}

function baseTrafficWorldPoint(
  st: AiBaseTrafficState,
  alongM: number,
  acrossM: number,
  groundAt: GroundFn,
): Vec3 {
  const { rw, dirSign, reverse } = st;
  const ux = rw.ux * dirSign;
  const uy = rw.uy * dirSign;
  const lx = -uy;
  const ly = ux;
  const thr = approachThreshold(st);
  const x = thr.x + ux * alongM + lx * acrossM;
  const y = thr.y + uy * alongM + ly * acrossM;
  const rwAlong = reverse ? rw.length - alongM : alongM;
  const u = clamp(rwAlong / Math.max(1, rw.length), 0, 1);
  const stripZ = rw.z0 + (rw.z1 - rw.z0) * u;
  const z = Math.max(stripZ, groundAt(x, y)) + st.gearLiftM;
  return { x, y, z };
}

/** Initial runway hold-short apron pose for a departing transport so it starts clear of the active runway. */
export function baseTrafficInitialPose(
  st: AiBaseTrafficState,
  groundAt: GroundFn,
): { pos: Vec3; vel: Vec3; q: Quat; power: number } {
  const pos = baseTrafficWorldPoint(st, st.alongM, st.acrossM, groundAt);
  const vel = { x: Math.sin(st.headingRad) * 0.05, y: Math.cos(st.headingRad) * 0.05, z: 0 };
  return {
    pos,
    vel,
    q: attitudeFromEuler(st.headingRad, 0, 0),
    power: 0.22,
  };
}

function steerHorizPose(
  pos: Vec3,
  vel: Vec3,
  goal: Vec3,
  targetSpeedMs: number,
  maxTurnRateRadS: number,
  dt: number,
  floorZ: number,
): { pos: Vec3; vel: Vec3; q: Quat; headingRad: number } {
  const dx = goal.x - pos.x;
  const dy = goal.y - pos.y;
  const wantHdg = Math.hypot(dx, dy) > 1 ? Math.atan2(dx, dy) : Math.atan2(vel.x, Math.max(1e-6, vel.y));
  const curSpd = Math.hypot(vel.x, vel.y);
  const curHdg = curSpd > 1 ? Math.atan2(vel.x, vel.y) : wantHdg;
  const diff = wrapPi(wantHdg - curHdg);
  const maxTurn = maxTurnRateRadS * dt;
  const newHdg = wrapPi(curHdg + clamp(diff, -maxTurn, maxTurn));
  const turnRate = dt > 1e-4 ? clamp(diff, -maxTurn, maxTurn) / dt : 0;
  const bankRad = clamp(Math.atan((Math.max(curSpd, targetSpeedMs) * turnRate) / 9.81), -28 * DEG, 28 * DEG);
  // With the sink in it: judged by the ground speed alone, an aircraft that came down steeply crept along at 20 m/s, nose down.
  const airSpd = Math.hypot(vel.x, vel.y, vel.z);
  const spd = airSpd > 5 ? airSpd + (targetSpeedMs - airSpd) * clamp(dt * 0.65, 0, 1) : targetSpeedMs;
  const steepest = Math.min(18, spd * 0.14);
  const dz = clamp((goal.z - pos.z) * 0.45, -steepest, steepest);
  const hSpd = Math.sqrt(Math.max(400, spd * spd - dz * dz));
  const nextVel = { x: Math.sin(newHdg) * hSpd, y: Math.cos(newHdg) * hSpd, z: dz };
  const nextPos = {
    x: pos.x + nextVel.x * dt,
    y: pos.y + nextVel.y * dt,
    z: Math.max(floorZ, pos.z + nextVel.z * dt),
  };
  const pitchRad = Math.atan2(nextVel.z, hSpd);
  return {
    pos: nextPos,
    vel: nextVel,
    q: attitudeFromEuler(newHdg, pitchRad, bankRad),
    headingRad: newHdg,
  };
}

export interface AiBaseTrafficStepResult {
  active: boolean;
  pos: Vec3;
  vel: Vec3;
  q: Quat;
  power: number;
  reheat: number;
  atcNotice?: 'final' | 'go-around' | 'hold-short';
  landedNow?: boolean;
  takeoffNow?: boolean;
}

/** Where a helicopter comes down: on the grass or apron beside the runway, a little way in. */
const HELO_PAD_ALONG_M = 400;
const HELO_PAD_ACROSS_M = 75;
const HELO_HOVER_M = 6;

/** How fast a transport taxis back to the start of the runway, m/s. */
const TAXI_BACK_MS = 11;

/**
 * Step a non-fighter AI transport/airlift aircraft through visual-range arrival, flare, rollout, turnaround,
 * hold-short, lineup, takeoff roll, and climbout; returns `active: false` when outside visual range in cruise.
 */
export function stepAiBaseTraffic(
  st: AiBaseTrafficState,
  pose: { pos: Vec3; vel: Vec3 },
  ctx: {
    atc: AtcTrafficBoard;
    actorId: string;
    timeS: number;
    dt: number;
    groundAt: GroundFn;
    viewerPos?: Vec3 | null;
    extraTrafficPos?: Vec3 | null;
    runwayCratered?: boolean;
    /** A helicopter's rotor, weight and share of engine power: he comes down beside the runway and goes up from there. */
    helo?: { state: HeloState; massKg: number; engines: number; rotor: ReturnType<typeof rotorOf> };
    /** Still far out: he keeps flying home on his own. */
    farOut?: boolean;
  },
): AiBaseTrafficStepResult {
  const { rw, dirSign, rwHeading } = st;
  const ux = rw.ux * dirSign;
  const uy = rw.uy * dirSign;
  const lx = -uy;
  const ly = ux;
  const thr = approachThreshold(st);
  const midX = rw.x0 + rw.ux * (rw.length * 0.5);
  const midY = rw.y0 + rw.uy * (rw.length * 0.5);
  const distViewerM = ctx.viewerPos ? Math.hypot(ctx.viewerPos.x - midX, ctx.viewerPos.y - midY) : Infinity;

  const setPhase = (next: AiBaseTrafficPhase): void => {
    st.phase = next;
    st.phaseTimeS = 0;
    if (next !== 'final' && next !== 'go-around' && next !== 'hold-short') {
      st.lastAtcNoticePhase = null;
    }
  };

  if (st.phase === 'cruise') {
    if (distViewerM > VISUAL_BASE_OPS_RANGE_M || ctx.runwayCratered || ctx.farOut || ctx.timeS < st.startDelayS) {
      return {
        active: false,
        pos: pose.pos,
        vel: pose.vel,
        q: attitudeFromEuler(st.headingRad, 0, 0),
        power: 0.75,
        reheat: 0,
      };
    }
    setPhase('approach');
    st.lastAtcNoticePhase = null;
  }

  st.phaseTimeS += ctx.dt;

  if (st.phase === 'approach') {
    if (distViewerM > VISUAL_BASE_OPS_RANGE_M * 1.25) {
      ctx.atc.release(ctx.actorId);
      setPhase('cruise');
      return {
        active: false,
        pos: pose.pos,
        vel: pose.vel,
        q: attitudeFromEuler(st.headingRad, 0, 0),
        power: 0.75,
        reheat: 0,
      };
    }
    if (ctx.helo) st.alongM = HELO_PAD_ALONG_M;
  }

  if (ctx.helo) {
    const { state, rotor, massKg, engines } = ctx.helo;
    const pad = baseTrafficWorldPoint(st, st.alongM, HELO_PAD_ACROSS_M, ctx.groundAt);
    st.acrossM = HELO_PAD_ACROSS_M;
    const fly = (cmd: Parameters<typeof stepHelo>[4]): AiBaseTrafficStepResult => {
      const p = stepHelo(state, rotor, massKg, pose, cmd, ctx.groundAt, ctx.dt, engines);
      st.headingRad = state.headingRad;
      st.speedMs = Math.hypot(p.vel.x, p.vel.y);
      return { active: true, ...p, reheat: 0 };
    };
    const parked = (power: number): AiBaseTrafficStepResult => ({
      active: true, pos: pad, vel: { x: Math.sin(st.headingRad) * 0.05, y: Math.cos(st.headingRad) * 0.05, z: 0 }, q: attitudeFromEuler(st.headingRad, 0, 0), power, reheat: 0,
    });
    const away = Math.hypot(pad.x - pose.pos.x, pad.y - pose.pos.y);
    if (st.phase === 'approach') {
      // Down a gentle slope, slower and slower, to a hover over his spot.
      if (away < 4 && st.speedMs < 1.5) setPhase('final');
      const slope = pad.z + HELO_HOVER_M + clamp(away - 60, 0, 2_500) * 0.09;
      return fly({ goal: { ...pad, z: slope }, speedMs: Math.min(rotor.kmh / 3.6, 12 + away * 0.03), clearM: 5, stop: true, headingRad: rwHeading });
    }
    if (st.phase === 'final' || st.phase === 'flare' || st.phase === 'rollout') {
      if (pose.pos.z <= pad.z + 0.15) {
        setPhase('turnaround');
        return { ...parked(0.25), landedNow: true };
      }
      const low = pose.pos.z - pad.z < 2.5;
      return fly({ goal: { ...pad, z: pose.pos.z - (low ? 1.6 : 4) }, speedMs: 4, clearM: st.gearLiftM, stop: true, land: true, headingRad: rwHeading });
    }
    if (st.phase === 'turnaround' || st.phase === 'hold-short') {
      const ready = st.phase === 'turnaround' ? st.phaseTimeS >= st.turnaroundDurS : ctx.timeS >= st.startDelayS;
      if (!ready || distViewerM > VISUAL_BASE_OPS_RANGE_M) {
        if (st.phase === 'hold-short' && ctx.timeS > st.startDelayS + 180) {
          setPhase('cruise');
          return { ...parked(0.75), active: false };
        }
        return parked(0.2);
      }
      setPhase('climbout');
      return { ...fly({ goal: { ...pad, z: pad.z + HELO_HOVER_M }, speedMs: 4, clearM: st.gearLiftM, stop: true, land: true, headingRad: rwHeading }), takeoffNow: true };
    }
    // Up to a hover, nose into the wind, then forwards and up.
    const up = pose.pos.z - pad.z;
    if (st.phaseTimeS < 12 && up < HELO_HOVER_M - 1 && away < 30) {
      return fly({ goal: { ...pad, z: pad.z + HELO_HOVER_M + 1 }, speedMs: 3, clearM: st.gearLiftM, stop: true, land: true, headingRad: rwHeading });
    }
    if (up > 150 || st.phaseTimeS > 75) {
      st.startDelayS = ctx.timeS + 240;
      st.initialMode = 'arrival';
      setPhase('cruise');
    }
    return fly({ goal: { x: pad.x + ux * 20_000, y: pad.y + uy * 20_000, z: pad.z + 10 + clamp(st.speedMs - 12, 0, 20) * 12 }, speedMs: rotor.kmh / 3.6, clearM: 4, headingRad: rwHeading });
  }

  if (st.phase === 'approach') {
    const k = st.circuit;
    const here = runwayCoords(rw, pose.pos.x, pose.pos.y);
    const aimAlong = st.reverse ? rw.length - 300 : 300;
    const distToAim = (aimAlong - here.along) * dirSign;
    const signedAcross = here.across * dirSign;
    const curSpd = Math.hypot(pose.vel.x, pose.vel.y);
    const curHdg = curSpd > 1 ? Math.atan2(pose.vel.x, pose.vel.y) : st.headingRad;
    const hdgErr = wrapPi(rwHeading - curHdg);
    const iafX = thr.x - ux * 9_000 * k;
    const iafY = thr.y - uy * 9_000 * k;
    const iafZ = thr.z + 9_000 * k * Math.tan(3 * DEG) + st.gearLiftM + 20;
    const clear = ctx.atc.isRunwayClear(st.ref.airfieldId, ctx.actorId, ctx.timeS, ctx.extraTrafficPos, rw);

    if (distToAim > 3_200 * k && distToAim < 11_500 * k && Math.abs(signedAcross) < 1_300 * k && Math.abs(hdgErr) < 38 * DEG) {
      if (ctx.runwayCratered) {
        ctx.atc.release(ctx.actorId);
        st.startDelayS = ctx.timeS + 180;
        setPhase('cruise');
        return {
          active: false,
          pos: pose.pos,
          vel: pose.vel,
          q: attitudeFromEuler(curHdg, 0, 0),
          power: 0.75,
          reheat: 0,
        };
      }
      if (clear) {
        ctx.atc.claim(st.ref.airfieldId, ctx.actorId, 'final', ctx.timeS);
        setPhase('final');
        st.lastAtcNoticePhase = 'final';
        const deck = Math.max(0, ctx.groundAt(pose.pos.x, pose.pos.y)) + st.gearLiftM + 35;
        const stepRes = steerHorizPose(pose.pos, pose.vel, { x: thr.x + ux * 300, y: thr.y + uy * 300, z: thr.z + st.gearLiftM }, st.vApproachMs, 14 * DEG, ctx.dt, deck);
        st.headingRad = stepRes.headingRad;
        st.speedMs = Math.hypot(stepRes.vel.x, stepRes.vel.y);
        return { active: true, ...stepRes, power: 0.62, reheat: 0, atcNotice: 'final' };
      }
      // Hold abeam IAF until active runway clears.
      const sideSign = signedAcross >= 0 ? 1 : -1;
      const holdGoal = { x: iafX + lx * 3_200 * k * sideSign, y: iafY + ly * 3_200 * k * sideSign, z: iafZ + 120 };
      const floorZ = Math.max(0, ctx.groundAt(pose.pos.x, pose.pos.y)) + 160 * k;
      const stepRes = steerHorizPose(pose.pos, pose.vel, holdGoal, st.vApproachMs * 1.15, 14 * DEG, ctx.dt, floorZ);
      st.headingRad = stepRes.headingRad;
      st.speedMs = Math.hypot(stepRes.vel.x, stepRes.vel.y);
      return { active: true, ...stepRes, power: 0.68, reheat: 0 };
    }

    const sideSign = Math.abs(signedAcross) < 350 * k ? 1 : (signedAcross >= 0 ? 1 : -1);
    const onDownwind = distToAim < 3_500 * k || (distToAim < 7_200 * k && (Math.abs(hdgErr) > 70 * DEG || Math.abs(signedAcross) > 1_500 * k));
    const leadBack = clamp(distToAim - 2_600 * k, 4_200 * k, 8_000 * k);
    const aim = onDownwind
      ? { x: thr.x + (lx * 2_400 * sideSign - ux * 8_800) * k, y: thr.y + (ly * 2_400 * sideSign - uy * 8_800) * k, z: iafZ + 90 }
      : { x: thr.x - ux * leadBack, y: thr.y - uy * leadBack, z: thr.z + leadBack * Math.tan(3 * DEG) + st.gearLiftM + 20 };
    const approachSpd = onDownwind ? Math.max(st.vApproachMs * 1.25, st.vClimbMs * 0.92) : st.vApproachMs * 1.12;
    const floorZ = Math.max(0, ctx.groundAt(pose.pos.x, pose.pos.y)) + 150 * k;
    const stepRes = steerHorizPose(pose.pos, pose.vel, aim, approachSpd, 14 * DEG, ctx.dt, floorZ);
    st.headingRad = stepRes.headingRad;
    st.speedMs = Math.hypot(stepRes.vel.x, stepRes.vel.y);
    return { active: true, ...stepRes, power: 0.68, reheat: 0 };
  }

  if (st.phase === 'final') {
    const here = runwayCoords(rw, pose.pos.x, pose.pos.y);
    const aimAlong = st.reverse ? rw.length - 300 : 300;
    const distToAim = (aimAlong - here.along) * dirSign;
    const signedAcross = here.across * dirSign;
    const clear = ctx.atc.isRunwayClear(st.ref.airfieldId, ctx.actorId, ctx.timeS, ctx.extraTrafficPos, rw);

    if (ctx.runwayCratered || (distToAim < 2_500 * st.circuit && !clear)) {
      ctx.atc.release(ctx.actorId);
      setPhase('go-around');
      const atcNotice = st.lastAtcNoticePhase === 'go-around' ? undefined : 'go-around';
      st.lastAtcNoticePhase = 'go-around';
      const climbGoal = { x: thr.x + ux * 10_000, y: thr.y + uy * 10_000, z: thr.z + 650 };
      const stepRes = steerHorizPose(pose.pos, pose.vel, climbGoal, st.vClimbMs, 16 * DEG, ctx.dt, thr.z + st.gearLiftM + 4);
      st.headingRad = stepRes.headingRad;
      st.speedMs = Math.hypot(stepRes.vel.x, stepRes.vel.y);
      return { active: true, ...stepRes, power: 0.96, reheat: 0, atcNotice };
    }

    ctx.atc.claim(st.ref.airfieldId, ctx.actorId, 'final', ctx.timeS);
    const tdPt = baseTrafficWorldPoint(st, 300, 0, ctx.groundAt);
    const dAlongNow = (here.along - (st.reverse ? rw.length : 0)) * dirSign;
    const deckPt = baseTrafficWorldPoint(st, clamp(dAlongNow, 0, rw.length), 0, ctx.groundAt);

    if (distToAim <= 260 && pose.pos.z - deckPt.z <= 14) {
      ctx.atc.claim(st.ref.airfieldId, ctx.actorId, 'runway', ctx.timeS);
      setPhase('flare');
    } else {
      const locOffsetRad = clamp(signedAcross * 0.0024, -22 * DEG, 22 * DEG);
      const wantHdg = wrapPi(rwHeading + locOffsetRad);
      const curSpd = Math.hypot(pose.vel.x, pose.vel.y);
      const curHdg = curSpd > 1 ? Math.atan2(pose.vel.x, pose.vel.y) : wantHdg;
      const diff = wrapPi(wantHdg - curHdg);
      const newHdg = wrapPi(curHdg + clamp(diff, -14 * DEG * ctx.dt, 14 * DEG * ctx.dt));
      const airSpd = Math.hypot(pose.vel.x, pose.vel.y, pose.vel.z);
      const spd = airSpd > 5 ? airSpd + (st.vApproachMs - airSpd) * clamp(ctx.dt * 0.9, 0, 1) : st.vApproachMs;
      const gsAlt = tdPt.z + Math.max(0, distToAim) * Math.tan(3 * DEG);
      const dz = clamp((gsAlt - pose.pos.z) * 1.1 - spd * Math.tan(3 * DEG) * 0.35, -9, 4);
      const hSpd = Math.sqrt(Math.max(400, spd * spd - dz * dz));
      const nextVel = { x: Math.sin(newHdg) * hSpd, y: Math.cos(newHdg) * hSpd, z: dz };
      const nextPos = {
        x: pose.pos.x + nextVel.x * ctx.dt,
        y: pose.pos.y + nextVel.y * ctx.dt,
        z: Math.max(deckPt.z, pose.pos.z + nextVel.z * ctx.dt),
      };
      const rollRad = clamp((diff / Math.max(ctx.dt, 1e-3)) * 0.25, -18 * DEG, 18 * DEG);
      st.headingRad = newHdg;
      st.speedMs = spd;
      return {
        active: true,
        pos: nextPos,
        vel: nextVel,
        q: attitudeFromEuler(newHdg, Math.atan2(nextVel.z, hSpd), rollRad),
        power: 0.56,
        reheat: 0,
      };
    }
  }

  if (st.phase === 'flare') {
    ctx.atc.claim(st.ref.airfieldId, ctx.actorId, 'runway', ctx.timeS);
    const here = runwayCoords(rw, pose.pos.x, pose.pos.y);
    const dAlongNow = (here.along - (st.reverse ? rw.length : 0)) * dirSign;
    const deckPt = baseTrafficWorldPoint(st, clamp(dAlongNow, 0, rw.length), clamp(here.across * dirSign, -10, 10), ctx.groundAt);
    const curHdg = Math.hypot(pose.vel.x, pose.vel.y) > 1 ? Math.atan2(pose.vel.x, pose.vel.y) : rwHeading;
    const newHdg = wrapPi(curHdg + clamp(wrapPi(rwHeading - curHdg), -10 * DEG * ctx.dt, 10 * DEG * ctx.dt));
    const spd = Math.max(st.vApproachMs * 0.86, Math.hypot(pose.vel.x, pose.vel.y) - 3.5 * ctx.dt);
    const nextZ = pose.pos.z - 0.85 * ctx.dt;
    const nextVel = { x: Math.sin(newHdg) * spd, y: Math.cos(newHdg) * spd, z: -0.85 };
    const nextPos = { x: pose.pos.x + nextVel.x * ctx.dt, y: pose.pos.y + nextVel.y * ctx.dt, z: Math.max(deckPt.z, nextZ) };
    st.headingRad = newHdg;
    st.speedMs = spd;
    if (nextPos.z <= deckPt.z + 0.4 || st.phaseTimeS >= 7) {
      const updated = runwayCoords(rw, nextPos.x, nextPos.y);
      const updatedAlong = (updated.along - (st.reverse ? rw.length : 0)) * dirSign;
      st.alongM = clamp(updatedAlong, 120, Math.max(180, rw.length * 0.55));
      st.acrossM = clamp(updated.across * dirSign, -6, 6);
      st.speedMs = st.vApproachMs * 0.88;
      st.headingRad = rwHeading;
      setPhase('rollout');
    } else {
      return {
        active: true,
        pos: nextPos,
        vel: nextVel,
        q: attitudeFromEuler(newHdg, 5.5 * DEG, 0),
        power: 0.28,
        reheat: 0,
      };
    }
  }

  if (st.phase === 'rollout') {
    ctx.atc.claim(st.ref.airfieldId, ctx.actorId, 'runway', ctx.timeS);
    const stopDistM = Math.max(200, (rw.length - 120 - st.alongM) * 1.6);
    const decel = Math.max(2.8, (st.speedMs * st.speedMs) / stopDistM);
    st.speedMs = Math.max(0, st.speedMs - decel * ctx.dt);
    st.alongM = clamp(st.alongM + st.speedMs * ctx.dt, 0, Math.max(100, rw.length - 90));
    st.acrossM *= Math.max(0, 1 - 2.0 * ctx.dt);
    st.headingRad = rwHeading;
    const pos = baseTrafficWorldPoint(st, st.alongM, st.acrossM, ctx.groundAt);
    const vel = { x: ux * Math.max(0.05, st.speedMs), y: uy * Math.max(0.05, st.speedMs), z: 0 };
    if (st.speedMs <= 2.0) {
      st.speedMs = 0;
      ctx.atc.release(ctx.actorId);
      setPhase('turnaround');
      return {
        active: true,
        pos,
        vel: { x: ux * 0.05, y: uy * 0.05, z: 0 },
        q: attitudeFromEuler(rwHeading, 0, 0),
        power: 0.2,
        reheat: 0,
        landedNow: true,
      };
    }
    return {
      active: true,
      pos,
      vel,
      q: attitudeFromEuler(rwHeading, 0, 0),
      power: 0.22,
      reheat: 0,
    };
  }

  if (st.phase === 'turnaround') {
    if (st.acrossM < 58) {
      st.acrossM = Math.min(58, st.acrossM + 6.0 * ctx.dt);
      st.headingRad = wrapPi(rwHeading - Math.PI * 0.5);
    } else {
      st.headingRad = wrapPi(rwHeading + Math.PI * 0.5);
    }
    const pos = baseTrafficWorldPoint(st, st.alongM, st.acrossM, ctx.groundAt);
    if (st.phaseTimeS >= st.turnaroundDurS && !ctx.runwayCratered) {
      // Unloaded: taxi back beside the runway to where the take-off starts.
      const taxiMs = Math.min(TAXI_BACK_MS, (st.phaseTimeS - st.turnaroundDurS) * 0.8 + 0.5);
      st.alongM = Math.max(45, st.alongM - taxiMs * ctx.dt);
      st.headingRad = wrapPi(rwHeading + Math.PI);
      if (st.alongM <= 45) {
        st.startDelayS = ctx.timeS;
        setPhase('hold-short');
      }
      return {
        active: true,
        pos: baseTrafficWorldPoint(st, st.alongM, st.acrossM, ctx.groundAt),
        vel: { x: -ux * taxiMs, y: -uy * taxiMs, z: 0 },
        q: attitudeFromEuler(st.headingRad, 0, 0),
        power: 0.24,
        reheat: 0,
      };
    }
    return {
      active: true,
      pos,
      vel: { x: Math.sin(st.headingRad) * 0.05, y: Math.cos(st.headingRad) * 0.05, z: 0 },
      q: attitudeFromEuler(st.headingRad, 0, 0),
      power: 0.16,
      reheat: 0,
    };
  }

  if (st.phase === 'hold-short') {
    st.alongM = 45;
    st.acrossM = 58;
    st.headingRad = wrapPi(rwHeading + Math.PI * 0.5);
    const pos = baseTrafficWorldPoint(st, st.alongM, st.acrossM, ctx.groundAt);
    const holdPose = {
      pos,
      vel: { x: Math.sin(st.headingRad) * 0.05, y: Math.cos(st.headingRad) * 0.05, z: 0 },
      q: attitudeFromEuler(st.headingRad, 0, 0),
      power: 0.22,
      reheat: 0,
    };
    if (ctx.runwayCratered) {
      return { active: true, ...holdPose };
    }
    if (distViewerM > VISUAL_BASE_OPS_RANGE_M) {
      if (ctx.timeS > st.startDelayS + 180) {
        setPhase('cruise');
        return { active: false, ...holdPose, power: 0.75 };
      }
      return { active: true, ...holdPose };
    }
    if (ctx.timeS < st.startDelayS) {
      return { active: true, ...holdPose };
    }
    if (!ctx.atc.isRunwayClear(st.ref.airfieldId, ctx.actorId, ctx.timeS, ctx.extraTrafficPos, rw)) {
      const atcNotice = st.lastAtcNoticePhase === 'hold-short' ? undefined : 'hold-short';
      st.lastAtcNoticePhase = 'hold-short';
      return { active: true, ...holdPose, atcNotice };
    }
    ctx.atc.claim(st.ref.airfieldId, ctx.actorId, 'runway', ctx.timeS);
    setPhase('lineup');
  }

  if (st.phase === 'lineup') {
    ctx.atc.claim(st.ref.airfieldId, ctx.actorId, 'runway', ctx.timeS);
    if (ctx.runwayCratered) {
      ctx.atc.release(ctx.actorId);
      setPhase('hold-short');
      const pos = baseTrafficWorldPoint(st, 45, 58, ctx.groundAt);
      return {
        active: true,
        pos,
        vel: { x: Math.sin(st.headingRad) * 0.05, y: Math.cos(st.headingRad) * 0.05, z: 0 },
        q: attitudeFromEuler(st.headingRad, 0, 0),
        power: 0.22,
        reheat: 0,
      };
    }
    st.acrossM = Math.max(0, st.acrossM - 9.0 * ctx.dt);
    st.alongM = Math.min(55, st.alongM + 2.5 * ctx.dt);
    const frac = 1 - clamp(st.acrossM / 58, 0, 1);
    const startHdg = wrapPi(rwHeading + Math.PI * 0.5);
    st.headingRad = wrapPi(startHdg + wrapPi(rwHeading - startHdg) * frac);
    const pos = baseTrafficWorldPoint(st, st.alongM, st.acrossM, ctx.groundAt);
    const vel = { x: Math.sin(st.headingRad) * 9, y: Math.cos(st.headingRad) * 9, z: 0 };
    if (st.acrossM < 1.5) {
      st.acrossM = 0;
      st.headingRad = rwHeading;
      st.speedMs = 6;
      setPhase('takeoff-roll');
      return {
        active: true,
        pos,
        vel: { x: ux * 6, y: uy * 6, z: 0 },
        q: attitudeFromEuler(rwHeading, 0, 0),
        power: 0.95,
        reheat: 0,
        takeoffNow: true,
      };
    }
    return {
      active: true,
      pos,
      vel,
      q: attitudeFromEuler(st.headingRad, 0, 0),
      power: 0.36,
      reheat: 0,
    };
  }

  if (st.phase === 'takeoff-roll') {
    ctx.atc.claim(st.ref.airfieldId, ctx.actorId, 'runway', ctx.timeS);
    const accel = clamp((st.vRotateMs * st.vRotateMs) / Math.max(900, rw.length * 1.15), 2.5, 4.4);
    st.speedMs += accel * ctx.dt;
    st.alongM += st.speedMs * ctx.dt;
    st.headingRad = rwHeading;
    const pos = baseTrafficWorldPoint(st, st.alongM, 0, ctx.groundAt);
    const vel = { x: ux * st.speedMs, y: uy * st.speedMs, z: 0 };
    const pitchRad = st.speedMs >= st.vRotateMs * 0.92 ? 4 * DEG : 0;
    if (st.speedMs >= st.vRotateMs || st.alongM >= rw.length - 220) {
      setPhase('climbout');
      return {
        active: true,
        pos,
        vel: { x: ux * Math.max(st.vRotateMs, st.speedMs), y: uy * Math.max(st.vRotateMs, st.speedMs), z: 6 },
        q: attitudeFromEuler(rwHeading, 8.5 * DEG, 0),
        power: 1.0,
        reheat: 0,
      };
    }
    return {
      active: true,
      pos,
      vel,
      q: attitudeFromEuler(rwHeading, pitchRad, 0),
      power: 1.0,
      reheat: 0,
    };
  }

  if (st.phase === 'climbout') {
    const curSpd = Math.hypot(pose.vel.x, pose.vel.y, pose.vel.z);
    const spd = curSpd + (st.vClimbMs - curSpd) * clamp(ctx.dt * 0.5, 0, 1);
    const pitchRad = 8.5 * DEG;
    const hSpd = spd * Math.cos(pitchRad);
    const vz = spd * Math.sin(pitchRad);
    const nextVel = { x: ux * hSpd, y: uy * hSpd, z: vz };
    const nextPos = {
      x: pose.pos.x + nextVel.x * ctx.dt,
      y: pose.pos.y + nextVel.y * ctx.dt,
      z: pose.pos.z + nextVel.z * ctx.dt,
    };
    const agl = nextPos.z - Math.max(0, ctx.groundAt(nextPos.x, nextPos.y));
    if (agl < 100) ctx.atc.claim(st.ref.airfieldId, ctx.actorId, 'runway', ctx.timeS);
    else ctx.atc.release(ctx.actorId);
    st.headingRad = rwHeading;
    st.speedMs = spd;
    if (agl >= 420 || st.phaseTimeS >= 28) {
      ctx.atc.release(ctx.actorId);
      st.startDelayS = ctx.timeS + 240;
      st.initialMode = 'arrival';
      setPhase('cruise');
    }
    return {
      active: true,
      pos: nextPos,
      vel: nextVel,
      q: attitudeFromEuler(rwHeading, pitchRad, 0),
      power: 0.96,
      reheat: 0,
    };
  }

  // 'go-around'
  ctx.atc.release(ctx.actorId);
  const goPitchRad = 8.0 * DEG;
  const goSpd = Math.max(st.vApproachMs, Math.hypot(pose.vel.x, pose.vel.y)) + (st.vClimbMs - st.vApproachMs) * clamp(ctx.dt * 0.5, 0, 1);
  const hSpd = goSpd * Math.cos(goPitchRad);
  const vz = goSpd * Math.sin(goPitchRad);
  const goVel = { x: ux * hSpd, y: uy * hSpd, z: vz };
  const goPos = { x: pose.pos.x + goVel.x * ctx.dt, y: pose.pos.y + goVel.y * ctx.dt, z: pose.pos.z + goVel.z * ctx.dt };
  const goAgl = goPos.z - Math.max(0, ctx.groundAt(goPos.x, goPos.y));
  st.headingRad = rwHeading;
  st.speedMs = goSpd;
  if (goAgl >= 360 && st.phaseTimeS >= 18) {
    if (ctx.runwayCratered) st.startDelayS = ctx.timeS + 180;
    setPhase(ctx.runwayCratered ? 'cruise' : 'approach');
  }
  return {
    active: true,
    pos: goPos,
    vel: goVel,
    q: attitudeFromEuler(rwHeading, goPitchRad, 0),
    power: 0.95,
    reheat: 0,
  };
}
