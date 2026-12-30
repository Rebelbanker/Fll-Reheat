import type { AircraftSpec } from './aircraft';
import { atmosphere, calibratedAirspeed } from './atmosphere';
import { attitudeFromEuler, eulerFromQuat } from './attitude';
import { computeAero, flapBlow, flapEffect } from './aero';
import { ControlInput, FlightData, commandSurfaces, neutralInput } from './controls';
import { gLimit } from './gLoad';
import { EngineState, N_IDLE, computeEngineOutput, newEngine, stepEngine, windmillingDragAreaM2 } from './engine';
import { heatLimitActive, heatMinutesLeft, limiterHeat, stepHeatSoak, totalTempK } from './thermal';
import { throttleCeiling } from './structure';
import {
  GearUnitState, RunwaySurfaceCondition, RunwaySurfaceModifiers, computeGear, newGearStates, runwaySurfaceFromWeather,
} from './gear';
import { type DepartureState, buffetLevel, createDeparture, departureMoments, pullForDeparture, stepDeparture } from './departure';
import { IcingSeverity, IcingState, createIcingState, icingAeroModifier, stepIcing } from './icing';
import { lookup } from './tables';
import {
  DEG, G0, Quat, Vec3, add, clamp, cross, madd, qDerivative, qNormalize, qRotate, qRotateInv, scale, sub, vec,
} from './vec';
import type { World } from './world';
import { NO_STORES, storeDragFactor, type StoresEffect } from './weapons';
import { noFx, type AirframeFx } from './combat/airframeFx';

/** Where a wing's lift acts, as a fraction of the half-span from the centreline (a rolling arm for lift lost on one side). Estimated. */
const LIFT_ARM_FRAC = 0.42;

/** The simulation runs at a fixed 100 Hz, always. Rendering interpolates; it never changes this. */
export const SIM_DT = 0.01;

export interface SimState {
  time: number;
  tick: number;
  /** Position of the centre of gravity, world axes (x east, y north, z up, metres). */
  pos: Vec3;
  /** Velocity relative to the ground, world axes (m/s). */
  vel: Vec3;
  /** Rotates body-axis vectors into world axes. */
  q: Quat;
  /** Angular velocity in body axes (rad/s): p roll, q pitch, r yaw. */
  omega: Vec3;
  fuelKg: number;
  engines: EngineState[];
  /** Actual control surface angles (radians) after actuator lag. */
  elevator: number;
  aileron: number;
  rudder: number;
  steer: number;
  /** 0..(number of flap detents - 1), moves smoothly between detents. */
  flapPos: number;
  /** 0 = up, 1 = down and locked. */
  gearPos: number;
  /** 0 = stowed, 1 = airbrakes fully extended. */
  speedBrakePos: number;
  nzInt: number;
  /** Automatic rudder trim integrator (radians) when assist is ON. */
  betaInt: number;
  /** Lateral wing-fuel imbalance (kg, positive = right wing heavier due to left wing tank leak). */
  fuelImbalanceKg: number;
  /** Kinetic-heating level: 0 cold, 1 = the heat budget is used up (see thermal.ts). */
  heatSoak: number;
  /** Minutes until heatSoak reaches 1 at the present temperature, or null if not heating. */
  heatMinutesLeft: number | null;
  /** True while the heat limit is holding the engines back (see thermal.ts). */
  heatLimited: boolean;
  /** Highest throttle lever position the speed limiter allows this step (1 = not limiting; only with assist on). */
  throttleLimit: number;
  /** Smoothed rate of change of the indicated airspeed, m/s per second. */
  casRate: number;
  airTime: number;
  gear: GearUnitState[];
  /** Airframe icing state (scaffolding seam driven by live sub-zero cloud/precip weather). */
  icing: IcingState;
  /** Spin state of an aircraft that can depart (departure.ts). */
  departure: DepartureState;
  /** True when bleed-air engine/wing anti-ice is switched on. */
  antiIceOn: boolean;
  /** Active runway surface braking & traction state. */
  runwaySurface: RunwaySurfaceModifiers;
  /** Non-null once the aircraft has crashed; the reason in plain words. */
  crashed: string | null;
  /** The control input applied in the latest step (so HUD and tests can see it). */
  lastInput: ControlInput;
  /** Derived values, refreshed every step. */
  data: DerivedData;
}

export interface DerivedData {
  alpha: number;
  beta: number;
  mach: number;
  qbar: number;
  tas: number;
  cas: number;
  cl: number;
  cd: number;
  /** Load factor along the body vertical axis, in g (about 1 at rest). */
  nz: number;
  /** The most g the flight control system allows with what is carried now (gLoad.ts). */
  gLimit: number;
  heading: number;
  pitch: number;
  roll: number;
  gamma: number;
  groundSpeed: number;
  verticalSpeed: number;
  altitudeMsl: number;
  altitudeAgl: number;
  /** Wind at the aircraft (m/s, world axes: east, north, up). */
  wind: Vec3;
  massKg: number;
  thrustN: number;
  /** Share of the flap lift the engines are blowing now (aero.ts flapBlow). */
  flapBlow: number;
  fuelFlowKgS: number;
  weightOnWheels: boolean;
  gearAlertSpeed: boolean;
  /** Ambient static air temperature (°C). */
  oatC: number;
  /** Total/ram air temperature at aircraft speed (°C). */
  ramTempC: number;
  /** Shaking of the airframe near the stall, 0..1. */
  buffet: number;
  /** Normalized airframe ice severity (0..1). */
  icingSeverity: number;
  /** Qualitative icing severity band. */
  icingZone: IcingSeverity;
  /** True when bleed-air anti-ice is engaged. */
  antiIceOn: boolean;
  /** Current runway surface grip state. */
  runwayCondition: RunwaySurfaceCondition;
}

export interface EnvironmentWeatherInput {
  temperatureC: number;
  liquidWaterGPerM3: number;
  rainRate: number;
  surfaceTempC?: number;
  surfaceWetness?: number;
}

export interface InitialConditions {
  pos: Vec3;
  heading: number;
  pitch?: number;
  roll?: number;
  /** True airspeed along the nose, m/s. */
  speed?: number;
  fuelKg?: number;
  gearDown?: boolean;
  flapSetting?: number;
  /** Spool engines to this throttle at the start (so an in-air start is not a cold start). */
  throttle?: number;
  /** What the aircraft carries (weight, drag, centre of gravity, inertia). None if not given. */
  stores?: StoresEffect;
  /** Optional ISA temperature offset in kelvin (0 = standard +15°C sea level). */
  deltaT?: number;
}

/** See `Simulation.sys`. */
export interface SystemsEffect {
  gearJammed: boolean;
  emergencyGear: boolean;
  leakSealedKgS: number;
  chuteDragM2: number;
}

interface Mat3 {
  m: [number, number, number, number, number, number, number, number, number];
}

function inertiaMatrix(ixx: number, iyy: number, izz: number, ixz: number, k: number): { i: Mat3; inv: Mat3 } {
  const a = ixx * k;
  const b = iyy * k;
  const c = izz * k;
  const d = ixz * k;
  const i: Mat3 = { m: [a, 0, -d, 0, b, 0, -d, 0, c] };
  // Inverse of [[a,0,-d],[0,b,0],[-d,0,c]]
  const det = a * c - d * d;
  const inv: Mat3 = { m: [c / det, 0, d / det, 0, 1 / b, 0, d / det, 0, a / det] };
  return { i, inv };
}

const mulMat = (mat: Mat3, v: Vec3): Vec3 => ({
  x: mat.m[0] * v.x + mat.m[1] * v.y + mat.m[2] * v.z,
  y: mat.m[3] * v.x + mat.m[4] * v.y + mat.m[5] * v.z,
  z: mat.m[6] * v.x + mat.m[7] * v.y + mat.m[8] * v.z,
});

interface Y {
  pos: Vec3;
  vel: Vec3;
  q: Quat;
  w: Vec3;
}

interface Dy {
  dpos: Vec3;
  dvel: Vec3;
  dq: Quat;
  dw: Vec3;
  /** Specific force along body axes (m/s2), for the g meter. */
  specificForceBody: Vec3;
}

export class Simulation {
  readonly spec: AircraftSpec;
  readonly world: World;
  /** Temperature offset from the standard atmosphere, kelvin. */
  deltaT = 0;
  state: SimState;
  /** What it carries. Counted in the mass, the inertia, the drag and the balance (a store off the centre of gravity pulls that way). */
  stores: StoresEffect;
  /**
   * What damage has done to the airframe (build D1): control authority, thrust, leaks, lost lift. Set by the engagement each tick from the
   * damage state; with none, every factor is 1 and the aircraft flies exactly as it always did.
   */
  fx: AirframeFx;
  /**
   * What the aircraft systems (aircraftSystems.ts) add to the flight: a gear leg that will not answer the lever, the emergency gear handle, fuel the
   * navigator has saved from a leak, and the brake parachute. All of them do nothing until set.
   */
  sys: SystemsEffect = { gearJammed: false, emergencyGear: false, leakSealedKgS: 0, chuteDragM2: 0 };
  /** Yaw moment from engines pulling unequally, N m (set in step, used in derivs). */
  private thrustYawNm = 0;
  /** Total windmilling drag area (m2) and yawing drag moment factor (m3) from dead engines. */
  private windmillDragM2 = 0;
  private windmillYawM3 = 0;
  /** Latest environment weather fed by the world/weather system (null until supplied). */
  private envWeather: EnvironmentWeatherInput | null = null;

  constructor(spec: AircraftSpec, world: World, ic: InitialConditions) {
    this.spec = spec;
    this.world = world;
    if (ic.deltaT !== undefined) this.deltaT = ic.deltaT;
    this.stores = ic.stores ?? NO_STORES;
    this.fx = noFx(spec.propulsion.engineCount);
    this.state = this.makeState(ic);
    this.refreshData(this.state, 0);
  }

  /** Enable or disable engine/airframe bleed-air anti-ice. */
  setAntiIce(on: boolean): void {
    this.state.antiIceOn = on;
    this.state.icing = { ...this.state.icing, antiIceOn: on };
    this.state.data.antiIceOn = on;
  }

  /** Toggle bleed-air anti-ice on/off and return the new state. */
  toggleAntiIce(): boolean {
    this.setAntiIce(!this.state.antiIceOn);
    return this.state.antiIceOn;
  }

  /** Supply live temperature, cloud LWC, and precipitation state from the weather system. */
  setEnvironmentWeather(w: EnvironmentWeatherInput): void {
    this.envWeather = w;
    if (w.surfaceTempC !== undefined || w.surfaceWetness !== undefined) {
      this.state.runwaySurface = runwaySurfaceFromWeather(
        w.rainRate,
        w.surfaceTempC ?? w.temperatureC,
        w.surfaceWetness ?? 0,
      );
      this.state.data.runwayCondition = this.state.runwaySurface.condition;
    }
  }

  private makeState(ic: InitialConditions): SimState {
    const spec = this.spec;
    const heading = ic.heading;
    const pitch = ic.pitch ?? 0;
    const roll = ic.roll ?? 0;
    const q = attitudeFromEuler(heading, pitch, roll);
    const speed = ic.speed ?? 0;
    const vel = qRotate(q, { x: speed, y: 0, z: 0 });
    const gearDown = ic.gearDown ?? true;
    const flapSetting = ic.flapSetting ?? 0;
    const engines = Array.from({ length: spec.propulsion.engineCount }, () => newEngine());
    const state: SimState = {
      time: 0,
      tick: 0,
      pos: { ...ic.pos },
      vel,
      q,
      omega: vec(),
      fuelKg: ic.fuelKg ?? spec.mass.defaultFuelKg,
      engines,
      elevator: 0,
      aileron: 0,
      rudder: 0,
      steer: 0,
      flapPos: flapSetting,
      gearPos: gearDown ? 1 : 0,
      speedBrakePos: 0,
      nzInt: 0,
      betaInt: 0,
      fuelImbalanceKg: 0,
      heatSoak: 0,
      heatMinutesLeft: null,
      heatLimited: false,
      throttleLimit: 1,
      casRate: 0,
      airTime: speed > 30 ? 5 : 0,
      gear: newGearStates(spec),
      icing: createIcingState(false),
      departure: createDeparture(),
      antiIceOn: false,
      runwaySurface: { condition: 'dry', frictionScale: 1, rollingExtra: 0 },
      crashed: null,
      lastInput: { ...neutralInput(), gearDown, flapSetting },
      data: {
        alpha: 0, beta: 0, mach: 0, qbar: 0, tas: 0, cas: 0, cl: 0, cd: 0, nz: 1, gLimit: this.spec.assist.nzMax, heading, pitch, roll, gamma: 0,
        groundSpeed: 0, verticalSpeed: 0, altitudeMsl: ic.pos.z, altitudeAgl: 0, wind: vec(), massKg: 0, thrustN: 0, flapBlow: 1, fuelFlowKgS: 0,
        weightOnWheels: false, gearAlertSpeed: false,
        oatC: 15, ramTempC: 15, buffet: 0, icingSeverity: 0, icingZone: 'none', antiIceOn: false, runwayCondition: 'dry',
      },
    };
    if (ic.throttle !== undefined) {
      // Pre-spool the engines so an airborne start does not begin with cold engines.
      for (let i = 0; i < 400; i++) {
        for (const e of engines) stepEngine(spec, e, ic.throttle, true, 0.05);
      }
    }
    return state;
  }

  /** The air's own motion at a place and the current time: gusty wind from the world if it has one, otherwise its steady wind. */
  private windAt(p: Vec3, t: number): Vec3 {
    const w = this.world;
    return w.windAt ? w.windAt(p.x, p.y, p.z, t) : w.wind;
  }

  get massKg(): number {
    return (
      this.spec.mass.emptyKg +
      this.spec.mass.crewKg +
      Math.max(this.state.fuelKg, 0) +
      this.stores.massKg +
      this.state.icing.iceMassKg
    );
  }

  /**
   * Give the aircraft a velocity of its own and recompute the derived values. Used to set up an aircraft already in flight, whose nose
   * sits above its flight path by the angle of attack (the constructor can only start it moving along the nose).
   */
  setVelocity(v: Vec3): void {
    this.state.vel = { ...v };
    this.refreshData(this.state, 0);
  }

  /**
   * Advance the simulation by one fixed step using the pilot's current inputs. The player's jet always steps at SIM_DT; AI jets use the
   * same model with a longer step (src/sim/ai/airframe.ts).
   */
  step(input: ControlInput, dt: number = SIM_DT): void {
    const s = this.state;
    const spec = this.spec;
    if (s.crashed) {
      s.time += dt;
      s.tick++;
      return;
    }
    s.lastInput = input;
    const mass = this.massKg;

    // ---- Low-speed airframe icing & automatic BLC bleed-air de-icing ----
    const air0 = atmosphere(s.pos.z, this.deltaT);
    const hasFuel = s.fuelKg > 0;
    const blcDeiceOn = s.flapPos >= 0.4 && flapEffect(spec, s.flapPos).thrustLoss > 0 && s.engines.some((e) => e.n > 0.35 && hasFuel);
    const effectiveAntiIce = s.antiIceOn || blcDeiceOn;
    if (this.envWeather || s.icing.iceMassKg > 0 || effectiveAntiIce) {
      const sample = this.envWeather ?? {
        temperatureC: air0.temperature - 273.15,
        liquidWaterGPerM3: 0,
        rainRate: 0,
      };
      s.icing = stepIcing(s.icing, sample, s.data.tas, dt, effectiveAntiIce);
    }
    const iceMod = icingAeroModifier(s.icing);

    // ---- Flight control system and actuators ----
    const fd = this.flightData(s);
    const cmd = commandSurfaces(spec, fd, input, s.nzInt, dt, s.betaInt);
    s.nzInt = cmd.nzInt;
    s.betaInt = cmd.betaInt;
    const c = spec.controls;
    const lag = 1 - Math.exp(-dt / 0.06);
    const move = (cur: number, target: number, rateDegPerS: number) => {
      const smoothed = cur + (target - cur) * lag;
      const maxStep = rateDegPerS * DEG * dt;
      return cur + clamp(smoothed - cur, -maxStep, maxStep);
    };
    // Damage: a lost tailplane or fin gives less authority; lost hydraulic pressure slows every actuator.
    const fxd = this.fx;
    s.elevator = move(s.elevator, cmd.elevator * fxd.pitch, c.elevatorRateDegPerS * fxd.controlRate);
    s.aileron = move(s.aileron, cmd.aileron * fxd.roll, c.aileronRateDegPerS * fxd.controlRate);
    s.rudder = move(s.rudder, cmd.rudder * fxd.yaw, c.rudderRateDegPerS * fxd.controlRate);
    s.steer = move(s.steer, cmd.steer, 80);

    // ---- Gear and flaps ----
    // Jammed gear stays where it is until the emergency handle blows it down; after that it stays down.
    const gearTarget = this.sys.emergencyGear || s.data.weightOnWheels ? 1 : this.sys.gearJammed ? s.gearPos : input.gearDown ? 1 : 0;
    // Hydraulic loss slows the gear, but never below 40 % speed going down.
    const gearRate = (gearTarget > s.gearPos ? Math.max(fxd.controlRate, 0.4) : fxd.controlRate) / spec.gear.retractTimeS;
    s.gearPos = clamp(s.gearPos + clamp(gearTarget - s.gearPos, -gearRate * dt, gearRate * dt), 0, 1);
    const flapTarget = clamp(input.flapSetting, 0, spec.aero.flaps.length - 1);
    const flapRate = spec.controls.flapRatePerS * fxd.controlRate;
    s.flapPos += clamp(flapTarget - s.flapPos, -flapRate * dt, flapRate * dt);
    const sbTarget = input.speedBrake ? 1 : 0;
    const sbRate = 0.85 * Math.max(fxd.controlRate, 0.35);
    s.speedBrakePos = clamp(s.speedBrakePos + clamp(sbTarget - s.speedBrakePos, -sbRate * dt, sbRate * dt), 0, 1);

    // ---- Engines ----
    let thrust = 0;
    let fuelFlow = 0;
    // With assist on, the flight control system pulls the throttle back to stay under the indicated-airspeed limit (structure.ts).
    s.throttleLimit = input.assist ? throttleCeiling(s.data.cas, s.casRate, spec.limits.vmoKias, spec.assist.overspeedBandKt, spec.assist.overspeedLeadS) : 1;
    const lever = Math.min(input.throttle, s.throttleLimit);
    let yawNm = 0;
    let wmDragM2 = 0;
    let wmYawM3 = 0;
    const nEng = s.engines.length;
    // ComputeEngineOutput already subtracts BLC bleed thrustLoss when blown flaps are active — avoid double-charging bleed penalty.
    const extraIceThrustLoss = blcDeiceOn && !s.antiIceOn ? 0 : iceMod.thrustLossFrac;
    const iceThrustScale = 1 - extraIceThrustLoss;
    for (let i = 0; i < nEng; i++) {
      const e = s.engines[i]!;
      const tf = fxd.thrust[i] ?? 1;
      // A destroyed engine is shut down (it spools down as if starved of fuel); a hurt one loses reheat below 55% and scales dry thrust.
      stepEngine(spec, e, lever, hasFuel && tf > 0, dt, s.pos.z, s.data.mach);
      if (tf <= 0 || !hasFuel) {
        e.reheat = 0;
        e.thrustN = 0;
        e.fuelFlowKgS = 0;
        const wm = windmillingDragAreaM2(spec, s.data.mach);
        wmDragM2 += wm;
        if (nEng === 2) wmYawM3 += (i === 0 ? -1 : 1) * spec.propulsion.lateralOffsetM * wm;
        else if (nEng === 4) {
          const arm = i === 0 ? -1.45 : i === 1 ? -0.65 : i === 2 ? 0.65 : 1.45;
          wmYawM3 += arm * spec.propulsion.lateralOffsetM * wm;
        }
      } else {
        if (tf < 0.55) e.reheat = 0;
        else if (tf < 1) e.reheat = Math.min(e.reheat, tf);
        computeEngineOutput(spec, e, air0, s.data.mach, s.flapPos, limiterHeat(spec.propulsion.heatSoak, s.heatSoak, s.heatLimited));
        e.thrustN *= tf * iceThrustScale;
      }
      thrust += e.thrustN;
      fuelFlow += e.fuelFlowKgS;
      // Engines pull from either side of the centreline: unequal thrust yaws the aircraft toward the weaker one (left engines first).
      if (nEng === 2) yawNm += (i === 0 ? 1 : -1) * e.thrustN * spec.propulsion.lateralOffsetM;
      else if (nEng === 4) {
        const arm = i === 0 ? 1.45 : i === 1 ? 0.65 : i === 2 ? -0.65 : -1.45;
        yawNm += arm * e.thrustN * spec.propulsion.lateralOffsetM;
      }
    }
    this.thrustYawNm = yawNm;
    this.windmillDragM2 = wmDragM2;
    this.windmillYawM3 = wmYawM3;
    // Fuel goes to the engines and out of any hole in a tank; asymmetric wing-tank leaks build a lateral roll imbalance.
    const leakFrac = fxd.fuelLeakKgS > 1e-4 ? clamp((fxd.fuelLeakKgS - this.sys.leakSealedKgS) / fxd.fuelLeakKgS, 0, 1) : 0;
    const netWingLeak = (fxd.fuelLeakLeftKgS - fxd.fuelLeakRightKgS) * leakFrac;
    if (Math.abs(netWingLeak) > 1e-4) {
      s.fuelImbalanceKg += netWingLeak * dt;
    } else if (Math.abs(s.fuelImbalanceKg) > 0.1) {
      s.fuelImbalanceKg *= Math.exp(-dt / 180);
    }
    s.fuelKg = Math.max(0, s.fuelKg - (fuelFlow + Math.max(0, fxd.fuelLeakKgS - this.sys.leakSealedKgS)) * dt);
    const maxImb = Math.min(1200, Math.max(0, s.fuelKg) * 0.25);
    s.fuelImbalanceKg = clamp(s.fuelImbalanceKg, -maxImb, maxImb);
    // Kinetic heating: the air piled up on the nose is hotter than the air around it (thermal.ts).
    const tt = totalTempK(air0.temperature, s.data.mach);
    s.heatSoak = stepHeatSoak(s.heatSoak, spec.propulsion.heatSoak, tt, dt);
    s.heatLimited = heatLimitActive(spec.propulsion.heatSoak, s.heatSoak, s.heatLimited);
    s.heatMinutesLeft = heatMinutesLeft(s.heatSoak, spec.propulsion.heatSoak, tt);

    // ---- Rigid-body integration (RK4) ----
    const brake = Math.max(input.brake, input.parkingBrake ? 1 : 0);
    // The airframe's own inertia scales with its mass (fuel); the stores add theirs as point masses about the clean centre of gravity.
    const st = this.stores;
    const k = (mass - st.massKg) / spec.mass.referenceMassKg;
    const iner = spec.mass.inertiaKgM2;
    const { i: I, inv: Iinv } = inertiaMatrix(iner.ixx + st.inertia.ixx / k, iner.iyy + st.inertia.iyy / k, iner.izz + st.inertia.izz / k, iner.ixz + st.inertia.ixz / k, k);
    const prevGear = s.gear;
    const iceModSnap = iceMod;
    const f = (y: Y): Dy => this.derivs(y, { mass, thrust, brake, I, Iinv, prevGear, iceMod: iceModSnap });
    const y0: Y = { pos: s.pos, vel: s.vel, q: s.q, w: s.omega };
    const k1 = f(y0);
    const k2 = f(this.advance(y0, k1, dt / 2));
    const k3 = f(this.advance(y0, k2, dt / 2));
    const k4 = f(this.advance(y0, k3, dt));
    const comb = (a: Vec3, b: Vec3, c2: Vec3, d: Vec3): Vec3 => ({
      x: (a.x + 2 * b.x + 2 * c2.x + d.x) / 6,
      y: (a.y + 2 * b.y + 2 * c2.y + d.y) / 6,
      z: (a.z + 2 * b.z + 2 * c2.z + d.z) / 6,
    });
    const dpos = comb(k1.dpos, k2.dpos, k3.dpos, k4.dpos);
    const dvel = comb(k1.dvel, k2.dvel, k3.dvel, k4.dvel);
    const dw = comb(k1.dw, k2.dw, k3.dw, k4.dw);
    const dq: Quat = {
      w: (k1.dq.w + 2 * k2.dq.w + 2 * k3.dq.w + k4.dq.w) / 6,
      x: (k1.dq.x + 2 * k2.dq.x + 2 * k3.dq.x + k4.dq.x) / 6,
      y: (k1.dq.y + 2 * k2.dq.y + 2 * k3.dq.y + k4.dq.y) / 6,
      z: (k1.dq.z + 2 * k2.dq.z + 2 * k3.dq.z + k4.dq.z) / 6,
    };
    s.pos = madd(s.pos, dpos, dt);
    s.vel = madd(s.vel, dvel, dt);
    s.omega = madd(s.omega, dw, dt);
    s.q = qNormalize({ w: s.q.w + dq.w * dt, x: s.q.x + dq.x * dt, y: s.q.y + dq.y * dt, z: s.q.z + dq.z * dt });
    s.time += dt;
    s.tick++;

    // ---- After the step: gear state, diagnostics, crash checks ----
    const gearNow = computeGear(
      spec,
      this.world,
      {
        pos: s.pos,
        vel: s.vel,
        q: s.q,
        omegaBody: s.omega,
        gearPos: s.gearPos,
        brakeLeft: brake,
        brakeRight: brake,
        steer: s.steer,
        surfaceFrictionScale: s.runwaySurface.frictionScale,
        surfaceRollingExtra: s.runwaySurface.rollingExtra,
      },
      prevGear,
    );
    s.gear = gearNow.units;
    s.airTime = gearNow.weightOnWheels ? 0 : s.airTime + dt;
    const casBefore = s.data.cas;
    this.refreshData(s, thrust, k4.specificForceBody, fuelFlow, gearNow.weightOnWheels);
    s.casRate += ((s.data.cas - casBefore) / dt - s.casRate) * (1 - Math.exp(-dt / 0.5));
    s.departure = stepDeparture(spec, s.departure, {
      alpha: s.data.alpha, beta: s.data.beta, r: s.omega.z, pull: pullForDeparture(input), stallScale: iceMod.clMaxScale,
      massRatio: mass / spec.mass.referenceMassKg, onGround: gearNow.weightOnWheels,
    }, dt);
    this.checkCrash(s, gearNow.overstroke);
  }

  private flightData(s: SimState): FlightData {
    const d = s.data;
    return {
      tas: d.tas,
      mach: d.mach,
      qbar: d.qbar,
      alpha: d.alpha,
      beta: d.beta,
      p: s.omega.x,
      q: s.omega.y,
      r: s.omega.z,
      gamma: d.gamma,
      roll: d.roll,
      pitch: d.pitch,
      nz: d.nz,
      nzMax: d.gLimit,
      massKg: this.massKg,
      thrustN: s.engines.reduce((a, e) => a + e.thrustN, 0),
      flapPos: s.flapPos,
      flapBlow: this.blow(s),
      airTime: s.airTime,
      groundSpeed: d.groundSpeed,
      iceScale: this.spec.aero.highAlpha ? icingAeroModifier(s.icing).clMaxScale : 1,
    };
  }

  /** Blown-flap strength from the spool speed of the engines (a stopped engine blows nothing). */
  private blow(s: SimState): number {
    const power = s.engines.reduce((a, e) => a + clamp((e.n - N_IDLE) / (1 - N_IDLE), 0, 1), 0) / Math.max(1, s.engines.length);
    return flapBlow(this.spec, power);
  }

  private advance(y: Y, d: Dy, h: number): Y {
    return {
      pos: madd(y.pos, d.dpos, h),
      vel: madd(y.vel, d.dvel, h),
      q: qNormalize({ w: y.q.w + d.dq.w * h, x: y.q.x + d.dq.x * h, y: y.q.y + d.dq.y * h, z: y.q.z + d.dq.z * h }),
      w: madd(y.w, d.dw, h),
    };
  }

  private derivs(
    y: Y,
    ctx: {
      mass: number;
      thrust: number;
      brake: number;
      I: Mat3;
      Iinv: Mat3;
      prevGear: GearUnitState[];
      iceMod: ReturnType<typeof icingAeroModifier>;
    },
  ): Dy {
    const s = this.state;
    const spec = this.spec;
    const air = atmosphere(y.pos.z, this.deltaT);
    const vAirWorld = sub(y.vel, this.windAt(y.pos, s.time));
    const vAirBody = qRotateInv(y.q, vAirWorld);
    const aero = computeAero(spec, {
      vAirBody,
      omegaBody: y.w,
      air,
      flapPos: s.flapPos,
      gearPos: s.gearPos,
      speedBrakePos: s.speedBrakePos,
      flapBlow: this.blow(s),
      surfaces: { elevator: s.elevator, aileron: s.aileron, rudder: s.rudder },
      extraCd0: ctx.iceMod.extraCd0,
      clMaxScale: ctx.iceMod.clMaxScale,
      heightAglM: Math.max(0.5, y.pos.z - this.world.groundHeight(y.pos.x, y.pos.y)),
    });
    const gear = computeGear(
      spec,
      this.world,
      {
        pos: y.pos,
        vel: y.vel,
        q: y.q,
        omegaBody: y.w,
        gearPos: s.gearPos,
        brakeLeft: ctx.brake,
        brakeRight: ctx.brake,
        steer: s.steer,
        surfaceFrictionScale: s.runwaySurface.frictionScale,
        surfaceRollingExtra: s.runwaySurface.rollingExtra,
      },
      ctx.prevGear,
    );
    const thrustBody: Vec3 = { x: ctx.thrust, y: 0, z: 0 };
    const gearBody = qRotateInv(y.q, gear.force);
    let fBody: Vec3 = add(add(aero.forceBody, thrustBody), gearBody);
    let mBody = add(aero.momentBody, gear.moment);
    if (spec.aero.highAlpha && s.airTime > 0) {
      const dep = departureMoments(spec, s.departure, {
        alpha: aero.alpha, beta: aero.beta, r: y.w.z, pull: pullForDeparture(s.lastInput), aileron: s.aileron, rudder: s.rudder,
        cnBeta: lookup(spec.aero.cnBetaPerRad, aero.mach), time: s.time, stallScale: ctx.iceMod.clMaxScale,
      });
      const qS = aero.qbar * spec.geometry.wingAreaM2;
      mBody = add(mBody, { x: qS * spec.geometry.spanM * dep.cl, y: qS * spec.geometry.meanChordM * dep.cm, z: qS * spec.geometry.spanM * dep.cn });
    }
    // Damage (build D1): lift a hurt or missing wing no longer carries, the roll that follows, drag from ragged panels, and unequal thrust.
    const fx = this.fx;
    if (fx.liftLeft < 1 || fx.liftRight < 1) {
      const halfLift = 0.5 * aero.cl * aero.qbar * spec.geometry.wingAreaM2;
      const lossL = 1 - fx.liftLeft;
      const lossR = 1 - fx.liftRight;
      const sa = Math.sin(aero.alpha);
      const ca = Math.cos(aero.alpha);
      const up = halfLift * (lossL + lossR); // the lift taken away, newtons along the lift direction (the lift is along -z of the wind axes: (-sin a, 0, cos a) is z_w)
      fBody = add(fBody, { x: -sa * up, y: 0, z: ca * up });
      mBody = add(mBody, { x: LIFT_ARM_FRAC * 0.5 * spec.geometry.spanM * halfLift * (lossR - lossL), y: 0, z: 0 });
    }
    if (fx.dragM2 > 0 && aero.tas > 0.5) {
      fBody = add(fBody, scale(vAirBody, -(aero.qbar * fx.dragM2) / aero.tas));
      if (fx.dragLeftM2 !== fx.dragRightM2) {
        const dragYawNm = (fx.dragRightM2 - fx.dragLeftM2) * aero.qbar * (LIFT_ARM_FRAC * 0.5 * spec.geometry.spanM);
        mBody = add(mBody, { x: 0, y: 0, z: dragYawNm });
      }
    }
    // The brake parachute pulls straight back along the air.
    if (this.sys.chuteDragM2 > 0 && aero.tas > 0.5) fBody = add(fBody, scale(vAirBody, -(aero.qbar * this.sys.chuteDragM2) / aero.tas));
    // Windmilling dead-engine drag & asymmetric yaw moment.
    if (this.windmillDragM2 > 0 && aero.tas > 0.5) {
      fBody = add(fBody, scale(vAirBody, -(aero.qbar * this.windmillDragM2) / aero.tas));
      if (this.windmillYawM3 !== 0) mBody = add(mBody, { x: 0, y: 0, z: aero.qbar * this.windmillYawM3 });
    }
    if (this.thrustYawNm !== 0) mBody = add(mBody, { x: 0, y: 0, z: this.thrustYawNm });
    const st = this.stores;
    // Stores in the airflow add drag along the air's direction plus asymmetric pylon yaw / belly pitch drag moments.
    if (st.dragAreaM2 > 0 && aero.tas > 0.5) {
      const df = storeDragFactor(aero.mach);
      const dragN = aero.qbar * st.dragAreaM2 * df;
      fBody = add(fBody, scale(vAirBody, -dragN / aero.tas));
      if (st.dragMomentM3 && (st.dragMomentM3.y !== 0 || st.dragMomentM3.z !== 0)) {
        mBody = add(mBody, { x: 0, y: -aero.qbar * st.dragMomentM3.z * df, z: aero.qbar * st.dragMomentM3.y * df });
      }
    }
    const specific = scale(fBody, 1 / ctx.mass);
    // A store off the clean centre of gravity presses on the airframe with its weight plus what the manoeuvre adds (the load the airframe
    // feels, the "specific force"): in level flight its weight, in a 5 g pull five times that. Moment = -(sum of m r) x specific force.
    if (st.massKg > 0) mBody = add(mBody, cross(specific, { x: st.momentKgM.x, y: st.momentKgM.y, z: st.momentKgM.z }));
    // Subtle fuel longitudinal CG shift and lateral wing-tank leak imbalance.
    const fuelNow = Math.max(0, s.fuelKg);
    if (fuelNow > 0) {
      const fuelFrac = clamp(fuelNow / Math.max(1, spec.mass.fuelCapacityKg), 0, 1);
      const xFuelCg = (fuelFrac - 0.55) * 0.03 * spec.geometry.meanChordM;
      const yFuelMoment = s.fuelImbalanceKg * (0.26 * spec.geometry.spanM);
      mBody = add(mBody, cross(specific, { x: fuelNow * xFuelCg, y: yFuelMoment, z: 0 }));
    }
    const accWorld = add(qRotate(y.q, specific), { x: 0, y: 0, z: -G0 });
    const iw = mulMat(ctx.I, y.w);
    const gyro = cross(y.w, iw);
    const dw = mulMat(ctx.Iinv, sub(mBody, gyro));
    return { dpos: y.vel, dvel: accWorld, dq: qDerivative(y.q, y.w), dw, specificForceBody: specific };
  }

  private refreshData(s: SimState, thrust: number, specific?: Vec3, fuelFlow = 0, wow = false): void {
    const air = atmosphere(s.pos.z, this.deltaT);
    const wind = this.windAt(s.pos, s.time);
    const vAirWorld = sub(s.vel, wind);
    const vAirBody = qRotateInv(s.q, vAirWorld);
    const iceMod = icingAeroModifier(s.icing);
    const aero = computeAero(this.spec, {
      vAirBody,
      omegaBody: s.omega,
      air,
      flapPos: s.flapPos,
      gearPos: s.gearPos,
      speedBrakePos: s.speedBrakePos,
      flapBlow: this.blow(s),
      surfaces: { elevator: s.elevator, aileron: s.aileron, rudder: s.rudder },
      extraCd0: iceMod.extraCd0,
      clMaxScale: iceMod.clMaxScale,
      heightAglM: Math.max(0.5, s.pos.z - this.world.groundHeight(s.pos.x, s.pos.y)),
    });
    const e = eulerFromQuat(s.q);
    const groundSpeed = Math.hypot(s.vel.x, s.vel.y);
    const speed = Math.hypot(s.vel.x, s.vel.y, s.vel.z);
    const ground = this.world.groundHeight(s.pos.x, s.pos.y);
    const d = s.data;
    d.alpha = aero.alpha;
    d.beta = aero.beta;
    d.mach = aero.mach;
    d.qbar = aero.qbar;
    d.tas = aero.tas;
    d.cas = aero.mach > 0.01 ? calibratedAirspeed(aero.mach, air.pressure) : 0;
    d.cl = aero.cl;
    d.cd =
      aero.cd +
      (this.stores.dragAreaM2 > 0 ? (this.stores.dragAreaM2 * storeDragFactor(aero.mach)) / this.spec.geometry.wingAreaM2 : 0) +
      this.windmillDragM2 / this.spec.geometry.wingAreaM2;
    d.nz = specific ? -specific.z / G0 : 1;
    d.heading = e.heading;
    d.pitch = e.pitch;
    d.roll = e.roll;
    d.gLimit = gLimit(this.spec, this.stores.massKg, aero.mach);
    d.gamma = speed > 1 ? Math.asin(clamp(s.vel.z / speed, -1, 1)) : 0;
    d.groundSpeed = groundSpeed;
    d.verticalSpeed = s.vel.z;
    d.altitudeMsl = s.pos.z;
    d.altitudeAgl = s.pos.z - ground;
    d.wind = wind;
    d.massKg = this.massKg;
    d.thrustN = thrust;
    d.flapBlow = this.blow(s);
    d.fuelFlowKgS = fuelFlow;
    d.weightOnWheels = wow;
    d.gearAlertSpeed = s.gearPos > 0.02 && s.gearPos < 0.98 && d.tas > this.spec.limits.maxGearSpeedMs;
    const oatC = air.temperature - 273.15;
    const blcActive = s.flapPos >= 0.4 && flapEffect(this.spec, s.flapPos).thrustLoss > 0 && s.engines.some((e) => e.n > 0.35 && s.fuelKg > 0);
    d.oatC = oatC;
    d.ramTempC = oatC + (d.tas * d.tas) / 2010;
    d.buffet = wow ? 0 : buffetLevel(this.spec, aero.alpha, iceMod.clMaxScale, aero.qbar, aero.mach);
    d.icingSeverity = s.icing.severity;
    d.icingZone = s.icing.zone;
    d.antiIceOn = s.antiIceOn || blcActive;
    d.runwayCondition = s.runwaySurface.condition;
  }

  private checkCrash(s: SimState, overstroke: string | null): void {
    if (s.crashed) return;
    const spec = this.spec;
    if (overstroke) {
      this.crash(s, `The ${overstroke} gear collapsed.`);
      return;
    }
    for (let i = 0; i < s.gear.length; i++) {
      const g = s.gear[i]!;
      const unit = spec.gear.units[i]!;
      if (g.contact && unit.kind === 'wheel' && g.touchdownSink > spec.limits.maxTouchdownSinkMs) {
        this.crash(s, `Hard landing: ${(g.touchdownSink * 196.85).toFixed(0)} ft/min on the ${unit.name} wheel.`);
        return;
      }
    }
    for (const p of spec.gear.crashPoints) {
      const w = add(s.pos, qRotate(s.q, { x: p.posM[0], y: p.posM[1], z: p.posM[2] }));
      const h = this.world.groundHeight(w.x, w.y);
      if (w.z < h - 0.05) {
        const water = this.world.surfaceAt(w.x, w.y).kind === 'water';
        this.crash(s, water ? 'Crashed into the sea.' : `The ${p.name} hit the ground.`);
        return;
      }
    }
  }

  private crash(s: SimState, reason: string): void {
    s.crashed = reason;
    s.vel = vec();
    s.omega = vec();
  }
}
