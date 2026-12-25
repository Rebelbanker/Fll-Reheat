import type { AircraftSpec } from './aircraft';
import { ControlInput, neutralInput } from './controls';
import { SIM_DT, Simulation } from './sim';
import { RunwaySpec, World, runwayFrame } from './world';
import { DEG } from './vec';
import type { StoresEffect } from './weapons';

export interface RunwayStartOptions {
  /** Start at the far end and take off in the opposite direction. */
  reverse?: boolean;
  /** Distance from the runway end to start from, metres. */
  alongM?: number;
  fuelKg?: number;
  flapSetting?: number;
  /** Sideways offset from the centreline, metres (positive to the left of the take-off direction). */
  offsetM?: number;
  /** What it carries (from the chosen loadout). */
  stores?: StoresEffect;
  /** Optional ISA temperature offset (K). */
  deltaT?: number;
}

/** Create a simulation parked on the runway, settled onto its wheels, engines at idle, parking brake on. */
export function startOnRunway(spec: AircraftSpec, world: World, runway: RunwaySpec, opts: RunwayStartOptions = {}): Simulation {
  const rw = runwayFrame(runway);
  const reverse = opts.reverse ?? false;
  const along = opts.alongM ?? 100;
  const dirSign = reverse ? -1 : 1;
  const alongFromEnd0 = reverse ? rw.length - along : along;
  const offset = opts.offsetM ?? 0;
  // Left of the take-off direction, in world axes.
  const lx = -rw.uy * dirSign;
  const ly = rw.ux * dirSign;
  const x = rw.x0 + rw.ux * alongFromEnd0 + lx * offset;
  const y = rw.y0 + rw.uy * alongFromEnd0 + ly * offset;
  const heading = reverse ? rw.heading + Math.PI : rw.heading;
  const ground = world.groundHeight(x, y);
  const wheels = spec.gear.units.filter((u) => u.kind === 'wheel');
  const startZ = wheels.length > 0
    ? Math.max(...wheels.map((u) => u.attachM[2] + u.freeLengthM - u.strokeM * 0.25))
    : 3.6;
  const sim = new Simulation(spec, world, {
    pos: { x, y, z: ground + startZ },
    heading,
    pitch: 2 * DEG,
    fuelKg: opts.fuelKg,
    flapSetting: opts.flapSetting ?? 1,
    gearDown: true,
    throttle: 0,
    stores: opts.stores,
    deltaT: opts.deltaT,
  });
  const parked: ControlInput = { ...neutralInput(), parkingBrake: true, flapSetting: opts.flapSetting ?? 1 };
  for (let i = 0; i < 400; i++) sim.step(parked); // four seconds to settle onto the struts
  sim.state.time = 0;
  sim.state.tick = 0;
  return sim;
}

export interface AirStartOptions {
  /** Where to start, in the world's local plane (metres). */
  x: number;
  y: number;
  /** Height above sea level, metres. */
  altitudeMslM: number;
  headingRad: number;
  /** True airspeed along the nose, m/s. */
  speedMs: number;
  fuelKg?: number;
  /** Engine throttle 0..1. Leave it out to have the throttle worked out so the jet holds its speed in level flight. */
  throttle?: number;
  /** What it carries (from the chosen loadout): heavier and draggier needs more throttle. */
  stores?: StoresEffect;
  /** Optional ISA temperature offset (K). */
  deltaT?: number;
}

/** Seconds flown at each trial throttle when working out the trim. Long enough to see an acceleration, short enough to cost nothing. */
const TRIM_SECONDS = 8;

const CALM = { x: 0, y: 0, z: 0 };

/**
 * The speed over the ground along the nose that gives the asked-for true airspeed. The simulation takes its starting speed over the ground,
 * so in a headwind the air-relative speed would otherwise start too high (and too low in a tailwind) and the jet would spend its first
 * seconds settling.
 */
function groundSpeedForAirspeed(world: World, opts: AirStartOptions): number {
  const w = world.windAt ? world.windAt(opts.x, opts.y, opts.altitudeMslM, 0) : world.wind;
  return opts.speedMs + w.x * Math.sin(opts.headingRad) + w.y * Math.cos(opts.headingRad);
}

/**
 * The throttle that holds speed in level flight at this height and speed, found by bisection: fly a few seconds with the stability assist
 * (stick centred holds the flight path) at a trial throttle in calm air over open sea, and see whether the jet speeds up or slows down.
 * Returns the lowest or highest setting when no throttle can hold the speed there (too slow for the drag, or too high and too thin for the engines).
 */
export function trimThrottle(spec: AircraftSpec, world: World, opts: Omit<AirStartOptions, 'throttle'>): number {
  // Calm air and no ground: the trim is about the aircraft and the air it is in, not the terrain or the day's gusts.
  const calm: World = { ...world, groundHeight: () => 0, groundNormal: () => ({ x: 0, y: 0, z: 1 }), wind: CALM, windAt: undefined };
  const initial = {
    pos: { x: opts.x, y: opts.y, z: opts.altitudeMslM }, heading: opts.headingRad, speed: opts.speedMs, fuelKg: opts.fuelKg, gearDown: false, flapSetting: 0,
    stores: opts.stores,
    deltaT: opts.deltaT,
  };
  const speedGain = (throttle: number): number => {
    const sim = new Simulation(spec, calm, { ...initial, throttle });
    const input: ControlInput = { ...neutralInput(), throttle, gearDown: false, flapSetting: 0, assist: true };
    const v0 = Math.hypot(sim.state.vel.x, sim.state.vel.y, sim.state.vel.z);
    for (let i = 0; i < TRIM_SECONDS / SIM_DT && !sim.state.crashed; i++) sim.step(input);
    return Math.hypot(sim.state.vel.x, sim.state.vel.y, sim.state.vel.z) - v0;
  };
  let lo = 0.15;
  let hi = 1;
  if (speedGain(lo) >= 0) return lo; // even idle does not slow it down
  if (speedGain(hi) <= 0) return hi; // even full reheat does not speed it up
  for (let i = 0; i < 10; i++) {
    const mid = (lo + hi) / 2;
    if (speedGain(mid) < 0) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** A simulation already in the air: gear and flaps up, engines running, stability assist on, at the throttle that holds its speed. */
export function startAirborne(spec: AircraftSpec, world: World, opts: AirStartOptions): Simulation {
  const throttle = opts.throttle ?? trimThrottle(spec, world, opts);
  return new Simulation(spec, world, {
    pos: { x: opts.x, y: opts.y, z: opts.altitudeMslM },
    heading: opts.headingRad,
    speed: groundSpeedForAirspeed(world, opts),
    fuelKg: opts.fuelKg,
    gearDown: false,
    flapSetting: 0,
    throttle,
    stores: opts.stores,
    deltaT: opts.deltaT,
  });
}

/**
 * Which way to take off: into the wind, as real airfields do. `reverse` is true if the wind is more behind than ahead when starting from
 * end 0. `headwindMs` is the component along the take-off run (negative means a tailwind, which this function never picks unless the
 * wind is exactly across the runway), `crosswindMs` the component from the right (positive) or left (negative).
 */
export function windFavouredDirection(runway: RunwaySpec, windFromDeg: number, windMs: number): { reverse: boolean; headwindMs: number; crosswindMs: number } {
  const rw = runwayFrame(runway);
  const rel = windFromDeg * DEG - rw.heading;
  const reverse = Math.cos(rel) < -1e-9;
  const along = reverse ? rel - Math.PI : rel;
  return { reverse, headwindMs: windMs * Math.cos(along), crosswindMs: windMs * Math.sin(along) };
}

/** Heading from the runway start, for the HUD's "on the centreline" readouts. */
export function runwayHeading(runway: RunwaySpec, reverse = false): number {
  const rw = runwayFrame(runway);
  return reverse ? rw.heading + Math.PI : rw.heading;
}

/** Step a simulation for a number of seconds with a controller function. */
export function run(sim: Simulation, seconds: number, controller: (sim: Simulation) => ControlInput): void {
  const n = Math.round(seconds / SIM_DT);
  for (let i = 0; i < n && !sim.state.crashed; i++) sim.step(controller(sim));
}
