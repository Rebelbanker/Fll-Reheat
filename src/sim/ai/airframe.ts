import type { AircraftSpec } from '../aircraft';
import { alphaForLift } from '../aero';
import { atmosphere } from '../atmosphere';
import { noFx, type AirframeFx } from '../combat/airframeFx';
import type { ControlInput } from '../controls';
import { startOnRunway } from '../scenario';
import { Simulation } from '../sim';
import { DEG, G0, Quat, Vec3, clamp } from '../vec';
import { addStoreRcs, createStoresRcsAccumulator, finalizeStoresRcsProfile } from '../rcsModel';
import type { WeaponSpec, StoresEffect, StationSpec } from '../weapons';
import { makeTerrainWorld, type RunwaySpec, type World } from '../world';
import { flyHands, newHands, type FlightIntent, type GroundFn, type HandsState } from './hands';

// An AI pilot's aeroplane: the player's flight model (Simulation) reading that type's aircraft.json, with a pilot's hands on it.
// The AI's own state (position, speed, fuel and so on) is copied out of it after every call. If something else has moved the aircraft
// (a mission placing it, a test), the flight model is rebuilt where it now is.

/** AI aircraft integrate at 50 steps a second (the player's jet at 100). */
export const AI_DT = 0.02;

/** The parts of an AI pilot's state that the aeroplane reads and writes. */
export interface AirframeView {
  pos: Vec3;
  vel: Vec3;
  q: Quat;
  headingRad: number;
  pitchRad: number;
  bankRad: number;
  speedMs: number;
  fuelKg: number;
  lastG: number;
}

export interface AiAirframe {
  readonly spec: AircraftSpec;
  readonly maxFuelKg: number;
  sim: Simulation;
  hands: HandsState;
  /** Time owed to the flight model, seconds (less than AI_DT between calls). */
  accS: number;
  /** What was last copied out, to notice a change made from outside. */
  wrote: { x: number; y: number; z: number; vx: number; vy: number; vz: number; speed: number; heading: number; fuel: number };
  /** The ground under this aircraft, as the caller last gave it. */
  ground: { at: GroundFn };
  world: World;
  stores: StoresEffect | null;
  /** The "no damage" factors, used when the caller reports none. */
  sound: AirframeFx;
  /** Engine state for heat and noise signatures: dry power 0 to 1, reheat 0 to 1. */
  power: number;
  reheat: number;
  /** Why it hit the ground or broke up, or null while flying. */
  crashed: string | null;
}

function makeWorld(ground: { at: GroundFn }, runways?: ReadonlyArray<RunwaySpec>): World {
  if (runways && runways.length > 0) {
    return makeTerrainWorld({ heightAt: (x, y) => Math.max(0, ground.at(x, y)) }, runways);
  }
  const water = { kind: 'water' as const, rollingExtra: 0.3, frictionScale: 0.3 };
  const land = { kind: 'rough' as const, rollingExtra: 0.07, frictionScale: 0.65 };
  return {
    // The sea is the floor where the terrain is below it.
    groundHeight: (x, y) => Math.max(0, ground.at(x, y)),
    groundNormal: () => ({ x: 0, y: 0, z: 1 }),
    surfaceAt: (x, y) => (ground.at(x, y) <= 0 ? water : land),
    wind: { x: 0, y: 0, z: 0 },
  };
}

/** A flight model already in the air at this position, heading, climb angle and speed, trimmed for 1 g. */
function airborneSim(spec: AircraftSpec, world: World, v: AirframeView, gamma: number, stores: StoresEffect | null, maxFuelKg = spec.mass.fuelCapacityKg): Simulation {
  const speed = Math.max(v.speedMs, 60);
  const heading = v.headingRad;
  const air = atmosphere(Math.max(0, v.pos.z));
  const fuelKg = clamp(v.fuelKg, 0, maxFuelKg);
  const mass = spec.mass.emptyKg + spec.mass.crewKg + fuelKg + (stores?.massKg ?? 0);
  const qS = 0.5 * air.density * speed * speed * spec.geometry.wingAreaM2;
  const mach = speed / air.soundSpeed;
  const alpha = alphaForLift(spec, mach, 0, (mass * G0 * Math.cos(gamma)) / Math.max(qS, 1), -5 * DEG, spec.assist.alphaLimitDeg * DEG);
  const sim = new Simulation(spec, world, {
    pos: { ...v.pos },
    heading,
    pitch: gamma + alpha,
    speed,
    fuelKg,
    gearDown: false,
    throttle: 0.65,
    stores: stores ?? undefined,
  });
  const cg = Math.cos(gamma);
  sim.setVelocity({ x: Math.sin(heading) * cg * speed, y: Math.cos(heading) * cg * speed, z: Math.sin(gamma) * speed });
  return sim;
}

function remember(af: AiAirframe, v: AirframeView): void {
  const w = af.wrote;
  w.x = v.pos.x;
  w.y = v.pos.y;
  w.z = v.pos.z;
  w.vx = v.vel.x;
  w.vy = v.vel.y;
  w.vz = v.vel.z;
  w.speed = v.speedMs;
  w.heading = v.headingRad;
  w.fuel = v.fuelKg;
}

function syncViewFromSim(af: AiAirframe, v: AirframeView, ahead: number): void {
  const s = af.sim.state;
  v.pos.x = s.pos.x + s.vel.x * ahead;
  v.pos.y = s.pos.y + s.vel.y * ahead;
  v.pos.z = s.pos.z + s.vel.z * ahead;
  v.vel = { ...s.vel };
  v.q = { ...s.q };
  v.headingRad = Math.atan2(Math.sin(s.data.heading), Math.cos(s.data.heading));
  v.pitchRad = s.data.pitch;
  v.bankRad = s.data.roll;
  v.speedMs = Math.hypot(s.vel.x, s.vel.y, s.vel.z);
  v.fuelKg = s.fuelKg;
  v.lastG = s.data.nz;
  const n = Math.max(1, s.engines.length);
  af.power = s.engines.reduce((a, e) => a + clamp((e.n - 0.3) / 0.7, 0, 1), 0) / n;
  af.reheat = s.engines.reduce((a, e) => a + e.reheat, 0) / n;
  remember(af, v);
}

export function createAiAirframe(
  spec: AircraftSpec,
  v: AirframeView,
  groundAt: GroundFn = () => 0,
  maxFuelKg = spec.mass.fuelCapacityKg,
  runways?: ReadonlyArray<RunwaySpec>,
): AiAirframe {
  const ground = { at: groundAt };
  const world = makeWorld(ground, runways);
  const speed = Math.hypot(v.vel.x, v.vel.y, v.vel.z);
  const gamma = speed > 1 ? Math.asin(clamp(v.vel.z / speed, -1, 1)) : 0;
  const capKg = Math.max(spec.mass.fuelCapacityKg, maxFuelKg);
  const sim = airborneSim(spec, world, v, gamma, null, capKg);
  v.fuelKg = sim.state.fuelKg;
  const af: AiAirframe = {
    spec,
    maxFuelKg: capKg,
    sim,
    hands: newHands(),
    accS: 0,
    wrote: { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, speed: 0, heading: 0, fuel: 0 },
    ground,
    world,
    stores: null,
    sound: noFx(spec.propulsion.engineCount),
    power: 0.65,
    reheat: 0,
    crashed: null,
  };
  remember(af, v);
  return af;
}

/** Build an AI airframe settled on its landing gear on a runway ready for 6-DOF takeoff. */
export function createRunwayAiAirframe(
  spec: AircraftSpec,
  v: AirframeView,
  runway: RunwaySpec,
  groundAt: GroundFn = () => 0,
  opts: {
    reverse?: boolean;
    alongM?: number;
    offsetM?: number;
    maxFuelKg?: number;
    runways?: ReadonlyArray<RunwaySpec>;
    stores?: StoresEffect | null;
  } = {},
): AiAirframe {
  const ground = { at: groundAt };
  const world = makeWorld(ground, opts.runways && opts.runways.length > 0 ? opts.runways : [runway]);
  const capKg = Math.max(spec.mass.fuelCapacityKg, opts.maxFuelKg ?? spec.mass.fuelCapacityKg);
  const fuelKg = clamp(v.fuelKg, 0, capKg);
  const sim = startOnRunway(spec, world, runway, {
    reverse: opts.reverse,
    alongM: opts.alongM,
    offsetM: opts.offsetM,
    fuelKg,
    stores: opts.stores ?? undefined,
  });
  const af: AiAirframe = {
    spec,
    maxFuelKg: capKg,
    sim,
    hands: newHands(),
    accS: 0,
    wrote: { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, speed: 0, heading: 0, fuel: 0 },
    ground,
    world,
    stores: opts.stores ?? null,
    sound: noFx(spec.propulsion.engineCount),
    power: 0.1,
    reheat: 0,
    crashed: null,
  };
  syncViewFromSim(af, v, 0);
  return af;
}

/** The mass, drag, and directional RCS of the missiles an AI aircraft still carries. */
export function missileLoadEffect(loads: ReadonlyArray<{ weapon: WeaponSpec | undefined; count: number }>): StoresEffect {
  let massKg = 0;
  let dragAreaM2 = 0;
  const rcsAcc = createStoresRcsAccumulator();
  const stubPylon: StationSpec = { id: 'ai-pylon', name: 'Wing Pylon', kind: 'pylon', posM: [0, 2.5, 0.4], maxKg: 1000, pylonMassKg: 25, pylonDragAreaM2: 0.015 };
  for (const l of loads) {
    const w = l.weapon;
    if (!w || l.count <= 0) continue;
    massKg += l.count * (w.physical.massKg + w.carriage.launcherMassKg);
    dragAreaM2 += l.count * (w.physical.carriageDragAreaM2 + w.carriage.launcherDragAreaM2);
    for (let i = 0; i < l.count; i++) addStoreRcs(rcsAcc, w, stubPylon, 1, 0);
  }
  const rcsProfile = finalizeStoresRcsProfile(rcsAcc);
  return { massKg, momentKgM: { x: 0, y: 0, z: 0 }, inertia: { ixx: 0, iyy: 0, izz: 0, ixz: 0 }, dragAreaM2, rcsM2: rcsProfile.frontalM2, rcsProfile, stores: [] };
}

export function setAirframeStores(af: AiAirframe, stores: StoresEffect): void {
  af.stores = stores;
  af.sim.stores = stores;
}

/** Rebuild the flight model if the caller has moved the aircraft or changed its speed, heading or fuel since the last call. */
function adoptOutsideChanges(af: AiAirframe, v: AirframeView): void {
  const w = af.wrote;
  const velChanged = v.vel.x !== w.vx || v.vel.y !== w.vy || v.vel.z !== w.vz;
  const moved = v.pos.x !== w.x || v.pos.y !== w.y || v.pos.z !== w.z;
  const turned = v.headingRad !== w.heading || v.speedMs !== w.speed;
  if (moved || velChanged || turned) {
    const speed = Math.hypot(v.vel.x, v.vel.y, v.vel.z);
    if (velChanged && !turned && speed > 1) {
      v.speedMs = speed;
      v.headingRad = Math.atan2(v.vel.x, v.vel.y);
    }
    const gamma = speed > 1 ? Math.asin(clamp(v.vel.z / speed, -1, 1)) : 0;
    af.sim = airborneSim(af.spec, af.world, v, gamma, af.stores, af.maxFuelKg);
    af.hands = newHands();
    af.accS = 0;
    af.crashed = null;
  } else if (v.fuelKg !== w.fuel) {
    af.sim.state.fuelKg = clamp(v.fuelKg, 0, af.maxFuelKg);
  }
}

/** Fly the aircraft for `dt` seconds toward what the pilot intends, and copy the result into the pilot's state. */
export function flyAiAirframe(af: AiAirframe, v: AirframeView, intent: FlightIntent, fx: AirframeFx | null, groundAt: GroundFn, dt: number): void {
  af.ground.at = groundAt;
  adoptOutsideChanges(af, v);
  const sim = af.sim;
  sim.fx = fx ?? af.sound;
  af.accS += dt;
  while (af.accS >= AI_DT - 1e-9) {
    af.accS -= AI_DT;
    sim.step(flyHands(sim, intent, af.hands, af.world.groundHeight, AI_DT), AI_DT);
    if (sim.state.crashed) {
      af.crashed = sim.state.crashed;
      af.accS = 0;
      break;
    }
  }
  syncViewFromSim(af, v, Math.max(0, af.accS));
}

/** Step an AI airframe with an explicit 6-DOF stick/throttle/gear/brake controller (takeoff roll or landing). */
export function flyAiAirframeWithController(
  af: AiAirframe,
  v: AirframeView,
  controller: (sim: Simulation, dt: number) => ControlInput,
  fx: AirframeFx | null,
  groundAt: GroundFn,
  dt: number,
): void {
  af.ground.at = groundAt;
  adoptOutsideChanges(af, v);
  const sim = af.sim;
  sim.fx = fx ?? af.sound;
  af.accS += dt;
  while (af.accS >= AI_DT - 1e-9) {
    af.accS -= AI_DT;
    sim.step(controller(sim, AI_DT), AI_DT);
    if (sim.state.crashed) {
      af.crashed = sim.state.crashed;
      af.accS = 0;
      break;
    }
  }
  syncViewFromSim(af, v, Math.max(0, af.accS));
}
