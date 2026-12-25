import type { AircraftSpec, GearSpec } from './aircraft';
import type { World } from './world';
import { Quat, Vec3, add, clamp, cross, dot, normalize, qRotate, qRotateInv, scale, sub } from './vec';

// Undercarriage: each unit is a spring-damper strut with a tyre at the end.
// The strut is treated as massless; its force acts on the airframe at the contact point.
// Tyre friction uses a smoothed (viscous near zero speed) model so a parked aircraft stays put
// at a fixed 100 Hz step without chattering.

export interface GearUnitState {
  name: string;
  /** Compression in metres (0 = fully extended and off the ground). */
  compression: number;
  /** Compression rate in m/s (positive = squashing). */
  compressionRate: number;
  /** Vertical load on the strut in newtons. */
  load: number;
  /** True while this unit is pressing on the ground. */
  contact: boolean;
  /** Speed (m/s) at which this unit first touched down on the latest contact. */
  touchdownSink: number;
}

/** Operational condition of a paved or gravel runway/taxiway surface. */
export type RunwaySurfaceCondition = 'dry' | 'wet' | 'slush' | 'icy';

/** Weather-driven braking/steering friction & rolling drag modifiers for runway surfaces. */
export interface RunwaySurfaceModifiers {
  condition: RunwaySurfaceCondition;
  frictionScale: number;
  rollingExtra: number;
}

/**
 * Derive runway surface braking/steering friction modifiers from precipitation rate,
 * ambient surface temperature (°C), and standing wetness (0..1).
 */
export function runwaySurfaceFromWeather(
  precipRate: number,
  surfaceTempC: number,
  standingWetness = 0,
): RunwaySurfaceModifiers {
  const wetness = clamp(Math.max(precipRate, standingWetness), 0, 1);
  if (wetness < 0.08) {
    return { condition: 'dry', frictionScale: 1.0, rollingExtra: 0 };
  }
  if (surfaceTempC < -1.5) {
    return { condition: 'icy', frictionScale: 0.38, rollingExtra: 0.006 };
  }
  if (surfaceTempC <= 1.5) {
    return { condition: 'slush', frictionScale: 0.54, rollingExtra: 0.014 };
  }
  return { condition: 'wet', frictionScale: 0.72, rollingExtra: 0.004 };
}

export interface GearInput {
  pos: Vec3;
  vel: Vec3;
  q: Quat;
  /** Angular velocity in body axes. */
  omegaBody: Vec3;
  gearPos: number;
  brakeLeft: number;
  brakeRight: number;
  /** Nose wheel angle in radians, positive = nose wheel points right. */
  steer: number;
  /** Optional weather-driven runway surface friction multiplier (1 = dry). */
  surfaceFrictionScale?: number;
  /** Optional weather-driven rolling drag increment (0 = dry). */
  surfaceRollingExtra?: number;
}

export interface GearResult {
  /** Total force on the airframe, world axes. */
  force: Vec3;
  /** Total moment about the centre of gravity, body axes. */
  moment: Vec3;
  units: GearUnitState[];
  /** A strut compressed far past its stroke: it has collapsed. */
  overstroke: string | null;
  /** True if any retractable wheel carries load (weight on wheels). */
  weightOnWheels: boolean;
}

/** The wheels are down and locked when gearPos is at (or very near) 1. */
const GEAR_DOWN_LOCKED = 0.98;

export function newGearStates(spec: AircraftSpec): GearUnitState[] {
  return spec.gear.units.map((u) => ({
    name: u.name,
    compression: 0,
    compressionRate: 0,
    load: 0,
    contact: false,
    touchdownSink: 0,
  }));
}

const DOWN: Vec3 = { x: 0, y: 0, z: 1 };

export function computeGear(spec: AircraftSpec, world: World, inp: GearInput, prev?: GearUnitState[]): GearResult {
  let force: Vec3 = { x: 0, y: 0, z: 0 };
  let momentWorld: Vec3 = { x: 0, y: 0, z: 0 };
  const units: GearUnitState[] = [];
  let overstroke: string | null = null;
  let wow = false;

  const steerDeg = inp.steer;
  spec.gear.units.forEach((u: GearSpec, i: number) => {
    const state: GearUnitState = {
      name: u.name,
      compression: 0,
      compressionRate: 0,
      load: 0,
      contact: false,
      touchdownSink: prev?.[i]?.touchdownSink ?? 0,
    };
    units.push(state);
    if (u.retractable && inp.gearPos < GEAR_DOWN_LOCKED) return;

    const attach: Vec3 = { x: u.attachM[0], y: u.attachM[1], z: u.attachM[2] };
    const aW = qRotate(inp.q, DOWN); // strut axis, pointing down the strut
    const attachW = add(inp.pos, qRotate(inp.q, attach));
    const full = add(attachW, scale(aW, u.freeLengthM));

    const h = world.groundHeight(full.x, full.y);
    const n = world.groundNormal(full.x, full.y);
    const denom = dot(aW, n);
    if (denom > -0.2) return; // strut pointing along the ground: no sensible contact
    const comp = ((full.z - h) * n.z) / denom;
    if (comp <= 0) return;

    // Compression rate: how fast the fully extended strut tip moves into the ground, measured along the surface
    // normal (not along the strut, which would count forward speed as compression when the nose is up).
    const tipBody: Vec3 = { x: attach.x, y: attach.y, z: attach.z + u.freeLengthM };
    const vTip = add(inp.vel, qRotate(inp.q, cross(inp.omegaBody, tipBody)));
    const compRate = dot(vTip, n) / denom;

    const stiffness = u.springNPerM;
    let fn = stiffness * comp;
    if (comp > u.strokeM) fn += stiffness * 8 * (comp - u.strokeM); // bottoming out: very stiff
    fn += (compRate > 0 ? u.dampCompressNsPerM : u.dampReboundNsPerM) * compRate;
    if (fn < 0) fn = 0;

    // Contact point and its velocity.
    const contactBody: Vec3 = { x: attach.x, y: attach.y, z: attach.z + u.freeLengthM - comp };
    const rW = qRotate(inp.q, contactBody);
    const vc = add(inp.vel, qRotate(inp.q, cross(inp.omegaBody, contactBody)));

    // Wheel heading: body forward, turned by the steering angle for a steered unit, flattened onto the ground.
    const steer = u.steer ? steerDeg : 0;
    const fW = qRotate(inp.q, { x: Math.cos(steer), y: Math.sin(steer), z: 0 });
    const fT = normalize(sub(fW, scale(n, dot(fW, n))));
    const sT = cross(n, fT); // points to the left of the wheel heading
    const vL = dot(vc, fT);
    const vS = dot(vc, sT);

    const surface = world.surfaceAt(full.x, full.y);
    const applyRunwayWeather = surface.kind === 'asphalt' || surface.kind === 'gravel';
    const wxFrictionScale = applyRunwayWeather ? (inp.surfaceFrictionScale ?? 1) : 1;
    const wxRollingExtra = applyRunwayWeather ? (inp.surfaceRollingExtra ?? 0) : 0;
    const brake = u.brake === 'left' ? inp.brakeLeft : u.brake === 'right' ? inp.brakeRight : 0;
    const muRoll = u.rollingResistance + surface.rollingExtra + wxRollingExtra;
    const muBrake = brake * spec.gear.wheelBrakeFriction;
    const muLimit = u.lateralFriction * surface.frictionScale * wxFrictionScale;

    // Longitudinal: rolling resistance plus braking, always opposing the motion. Smoothed near zero speed.
    let fx = -fn * (muRoll + muBrake * surface.frictionScale * wxFrictionScale) * Math.tanh(vL / 0.4);
    // Lateral: grows with slip angle and saturates at the friction limit.
    const slip = vS / Math.sqrt(vL * vL + 0.25);
    let fs = -fn * muLimit * Math.tanh(6 * slip);
    // Friction circle: total tyre force cannot exceed what the surface can give.
    const total = Math.hypot(fx, fs);
    const cap = fn * Math.max(muLimit, muRoll + muBrake);
    if (total > cap && total > 0) {
      const k = cap / total;
      fx *= k;
      fs *= k;
    }

    const f = add(add(scale(n, fn), scale(fT, fx)), scale(sT, fs));
    force = add(force, f);
    momentWorld = add(momentWorld, cross(rW, f));

    state.compression = comp;
    state.compressionRate = compRate;
    state.load = fn;
    state.contact = comp > 0.002;
    if (state.contact && !(prev?.[i]?.contact)) state.touchdownSink = -vc.z;
    if (u.kind === 'wheel' && state.contact) wow = true;
    if (comp > u.strokeM * 1.5 && overstroke === null) overstroke = u.name;
  });

  return {
    force,
    moment: qRotateInv(inp.q, momentWorld),
    units,
    overstroke,
    weightOnWheels: wow,
  };
}

/** Where each unit's wheel contact point sits, for the renderer (world axes). */
export function gearContactPoints(spec: AircraftSpec, pos: Vec3, q: Quat, units: GearUnitState[]): Vec3[] {
  return spec.gear.units.map((u, i) => {
    const comp = units[i]?.compression ?? 0;
    return add(pos, qRotate(q, { x: u.attachM[0], y: u.attachM[1], z: u.attachM[2] + u.freeLengthM - comp }));
  });
}

export const clampSteer = (rad: number, limit: number): number => clamp(rad, -limit, limit);
