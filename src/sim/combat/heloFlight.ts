import type { AircraftSpec } from '../aircraft';
import { atmosphere } from '../atmosphere';
import { attitudeFromEuler } from '../attitude';
import { DEG, G0, clamp, type Quat, type Vec3 } from '../vec';

// Flight model for helicopters, all flown by the computer (ADR-134). The rotor makes one force, square to its disc. The pilot tilts the disc to
// speed up, slow down and turn, and every bit of lift, drag and climb has to come out of what the engines can give at that height.
// Momentum theory (Glauert) for the lift, blade drag, drag of the body. No blades, no flapping: cheap enough for a dozen at once.

interface Rotor {
  radiusM: number;
  /** Two rotors on one mast. */
  coaxial?: boolean;
  /** What reaches the main rotor at sea level (W): less than the brochure figure, set so that it hovers as high as published. */
  powerW: number;
  /** Turning the blades against the air, in the hover (W). */
  profileW: number;
  /** Drag area of the body (m²), set so that it flies as fast as published. */
  dragM2: number;
  /** Most g it pulls. */
  nMax: number;
  /** Range on internal fuel (km) at cruising speed (km/h). */
  rangeKm: number;
  kmh: number;
  maxKmh: number;
  /** Rate of climb it is used at, m/s. */
  climbMs: number;
}

/**
 * Published: Mi-24V rotor 17.3 m, 335 km/h, 12.5 m/s, hover to 1,500 m, 450 km (aerospaceweb.org); Ka-27 two rotors of 15.8 m, 270 km/h,
 * 980 km at 205 km/h; Mi-8 21.3 m, 250 km/h, 495 km on the normal tanks and about 930 km with the long-range tanks that its 2,600 kg stand for;
 * HH-3E 18.9 m, 265 km/h (Wikipedia). Economical speeds of Mi-24 and Mi-8 and the HH-3E's range without outside tanks are estimates, and so is nMax.
 */
const ROTORS: Readonly<Record<string, Rotor>> = {
  'mi-24v': { radiusM: 8.65, powerW: 2.62e6, profileW: 4.4e5, dragM2: 3, nMax: 1.75, rangeKm: 450, kmh: 230, maxKmh: 335, climbMs: 12.5 },
  'ka-27': { radiusM: 7.95, coaxial: true, powerW: 2.45e6, profileW: 4.5e5, dragM2: 5.6, nMax: 1.6, rangeKm: 980, kmh: 205, maxKmh: 270, climbMs: 10 },
  'mi-8': { radiusM: 10.65, powerW: 2.07e6, profileW: 4.6e5, dragM2: 5.6, nMax: 1.5, rangeKm: 930, kmh: 220, maxKmh: 250, climbMs: 8 },
  'hh-3e': { radiusM: 9.45, powerW: 1.8e6, profileW: 4e5, dragM2: 4.1, nMax: 1.5, rangeKm: 1000, kmh: 230, maxKmh: 265, climbMs: 8 },
};

const mods = new Map<string, Rotor>();
/** A helicopter we have no figures for (a mod): sized from its rotor and weight like the Mi-8. */
export function rotorOf(spec: AircraftSpec): Rotor {
  const known = ROTORS[spec.id] ?? mods.get(spec.id);
  if (known) return known;
  const like = ROTORS['mi-8']!;
  const r = clamp(spec.geometry.spanM / 2, 4, 16);
  const w = (spec.mass.emptyKg + spec.mass.fuelCapacityKg) / 9860;
  const k = (w ** 1.5 * like.radiusM) / r;
  const made = { ...like, radiusM: r, powerW: like.powerW * k, profileW: like.profileW * k, dragM2: like.dragM2 * k, rangeKm: 600 };
  mods.set(spec.id, made);
  return made;
}

/** Extra for swirl, tips and the tail rotor. */
const INDUCED_FACTOR = 1.2;
/** The engines lose more with height than the air thins. */
const POWER_LAPSE = 1.15;

/** Air the rotor must push down to hold `liftN` at `airMs` across the disc (m/s): Glauert, the exact root of v⁴ + V²v² = vh⁴. */
function inducedMs(r: Rotor, liftN: number, airMs: number, rho: number): number {
  const vh2 = liftN / (2 * rho * Math.PI * r.radiusM * r.radiusM * (r.coaxial ? 1.25 : 1));
  const V2 = airMs * airMs;
  return Math.sqrt(Math.max(0, (Math.sqrt(V2 * V2 + 4 * vh2 * vh2) - V2) / 2));
}

/** Power for the lift and the blades, without what goes into pushing it forwards or up (W). `aglM`: close to the ground it floats on its own air. */
function liftPowerW(r: Rotor, liftN: number, airMs: number, rho: number, aglM: number): number {
  const z = Math.max(aglM + 3, r.radiusM * 0.45);
  const cushion = airMs < 20 ? 1 - ((r.radiusM / (4 * z)) ** 2) * (1 - airMs / 20) : 1;
  const mu = airMs / 218;
  // Fast, the blade on the one side nearly meets the speed of sound and the one on the other side nearly stalls.
  const fast = Math.max(0, airMs / (r.maxKmh / 3.6) - 0.92);
  return INDUCED_FACTOR * liftN * inducedMs(r, liftN, airMs, rho) * cushion + r.profileW * (rho / 1.225) * (1 + 4.65 * mu * mu + 25 * fast * fast);
}

export const heloPowerAvailableW = (r: Rotor, altM: number): number => r.powerW * (atmosphere(Math.max(0, altM)).density / 1.225) ** POWER_LAPSE;

/** Power for steady flight at this speed, climb and weight (W). */
export function heloLevelPowerW(r: Rotor, massKg: number, airMs: number, altM: number, climbMs = 0, aglM = 1000): number {
  const rho = atmosphere(Math.max(0, altM)).density;
  const drag = 0.5 * rho * r.dragM2 * airMs * airMs;
  const w = massKg * G0;
  return liftPowerW(r, Math.hypot(w, drag), airMs, rho, aglM) + drag * airMs + w * climbMs;
}

/** What his engines burn at this power (kg/s): a turbine burns a quarter even when idle. Scaled so that he flies as far as published. */
export function heloBurnKgS(spec: AircraftSpec, powerW: number): number {
  const r = rotorOf(spec);
  const v = r.kmh / 3.6;
  const share = (p: number) => 0.25 + 0.75 * (p / r.powerW);
  const cruiseW = heloLevelPowerW(r, spec.mass.emptyKg + spec.mass.crewKg + spec.mass.fuelCapacityKg * 0.5, v, 300);
  return ((spec.mass.fuelCapacityKg * 0.95 * v) / (r.rangeKm * 1000)) * (share(powerW) / share(cruiseW));
}

export interface HeloState {
  headingRad: number;
  /** Pull of the rotor to the side against its pull upwards (east, north). */
  tiltE: number;
  tiltN: number;
  powerW: number;
  /** Share of the power he can have that he uses. */
  power: number;
}

export interface HeloCommand {
  goal: Vec3;
  speedMs: number;
  /** Least height above the ground (m). */
  clearM: number;
  /** Follow the ground at `clearM`; otherwise he makes for the height of the goal. */
  hug?: boolean;
  /** Slow down and stop over the goal. */
  stop?: boolean;
  /** Where the nose points when he hardly moves. */
  headingRad?: number;
  /** Steeper turns and dives. */
  hard?: boolean;
  /** Down to the ground itself. */
  land?: boolean;
}

export interface HeloPose { pos: Vec3; vel: Vec3; q: Quat; power: number }

const LOOK_S = [1.2, 2.5, 4.5, 7];
/** How fast he can tilt the disc (time constant, s). */
const TILT_S = 0.5;
const YAW_RAD_S = 45 * DEG;
/** At cruising speed the body sits level on a mast that leans forward this much. */
const MAST_RAD = 4 * DEG;
const wrapPi = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

export const newHeloState = (vel: Vec3, headingRad?: number): HeloState => ({
  headingRad: headingRad ?? Math.atan2(vel.x, Math.hypot(vel.x, vel.y) > 1e-3 ? vel.y : 1), tiltE: 0, tiltN: 0, powerW: 0, power: 0.6,
});

/** One step: what the pilot wants, what the rotor can give, where that takes him. `engines`: share of engine power he still has. */
export function stepHelo(
  h: HeloState, r: Rotor, massKg: number, pose: { pos: Vec3; vel: Vec3 }, cmd: HeloCommand,
  groundAt: (x: number, y: number) => number, dt: number, engines = 1,
): HeloPose {
  const { pos, vel } = pose;
  const ground = (x: number, y: number) => Math.max(0, groundAt(x, y));
  const V = Math.hypot(vel.x, vel.y);
  const rho = atmosphere(Math.max(0, pos.z)).density;
  const w = massKg * G0;
  const gNow = ground(pos.x, pos.y);

  // The ground ahead: how fast he must climb to clear it.
  let need = -Infinity;
  let peak = gNow;
  if (!cmd.land) {
    for (const s of LOOK_S) {
      const g = ground(pos.x + vel.x * s, pos.y + vel.y * s);
      if (s < 3) peak = Math.max(peak, g);
      need = Math.max(need, (g + cmd.clearM - pos.z) / s);
    }
  }
  const dx = cmd.goal.x - pos.x;
  const dy = cmd.goal.y - pos.y;
  const dist = Math.hypot(dx, dy);
  const goalZ = cmd.hug ? peak + cmd.clearM : cmd.goal.z;
  const sink = cmd.land ? 2.5 : cmd.hard ? Math.max(6, V * 0.3) : Math.max(4, Math.min(9, V * 0.18));
  const climb = cmd.hard || cmd.hug ? 20 : r.climbMs;
  const wantVz = Math.max(clamp((goalZ - pos.z) * 0.5, -sink, climb), Math.min(need, 25));

  // Speed: slower where the hill is steeper than he can climb, and in time to stop.
  let want = Math.min(cmd.speedMs, r.maxKmh / 3.6);
  if (need > 9) want = Math.max(15, want * (9 / need));
  if (cmd.stop) want = Math.min(want, Math.sqrt(2 * 1.3 * Math.max(0, dist - 2)) * 0.9, dist * 0.35);
  const toGoal = dist > 1 ? Math.atan2(dx, dy) : h.headingRad;
  let aE: number;
  let aN: number;
  if (V > 12 && !(cmd.stop && dist < 120)) {
    const track = Math.atan2(vel.x, vel.y);
    const along = clamp((want - V) * 0.4, -3.5, 3);
    const side = clamp(wrapPi(toGoal - track) * 0.9, -0.9, 0.9) * V;
    const ux = vel.x / V;
    const uy = vel.y / V;
    aE = ux * along + uy * side;
    aN = uy * along - ux * side;
  } else {
    aE = (Math.sin(toGoal) * want - vel.x) * 0.7;
    aN = (Math.cos(toGoal) * want - vel.y) * 0.7;
  }

  // The rotor: upwards first, then the tilt that is left within his g and his power.
  const thin = clamp(rho / 1.225, 0.5, 1);
  const nMax = (r.nMax - 0.35 * clamp((V * 3.6) / r.maxKmh - 0.75, 0, 0.25) * 4) * thin;
  const up = massKg * clamp(G0 + clamp((wantVz - vel.z) * 1.2, cmd.hard || cmd.hug ? -5 : -3, 6), 0.3 * G0, nMax * G0);
  const dragK = 0.5 * rho * r.dragM2 * Math.hypot(V, vel.z);
  let hE = massKg * aE + dragK * vel.x;
  let hN = massKg * aN + dragK * vel.y;
  const most = Math.min(Math.sqrt(Math.max(0, (nMax * w) ** 2 - up * up)), up * Math.tan((cmd.hard ? 55 : 32) * DEG));
  const ask = Math.hypot(hE, hN);
  if (ask > most) { hE *= most / ask; hN *= most / ask; }
  const aglM = pos.z - gNow;
  const have = heloPowerAvailableW(r, pos.z) * engines;
  const powerFor = (u: number, e: number, n: number) => liftPowerW(r, Math.hypot(u, e, n), V, rho, aglM) + u * vel.z + e * vel.x + n * vel.y;
  const wanted = powerFor(up, hE, hN);
  let lift = up;
  if (wanted > have) {
    // Too much asked: first less push forwards (he slows down), then less lift (he sinks).
    if (V > 8) {
      const less = Math.min((wanted - have) / V, massKg * 2.5);
      hE -= (vel.x / V) * less;
      hN -= (vel.y / V) * less;
    }
    for (let i = 0; i < 5 && powerFor(lift, hE, hN) > have; i++) lift *= 0.93;
  }
  const k = 1 - Math.exp(-dt / TILT_S);
  h.tiltE += (hE / lift - h.tiltE) * k;
  h.tiltN += (hN / lift - h.tiltN) * k;
  h.powerW = clamp(powerFor(lift, lift * h.tiltE, lift * h.tiltN), 0, have);
  h.power = have > 0 ? h.powerW / have : 0;

  const nextVel = {
    x: vel.x + ((lift * h.tiltE - dragK * vel.x) / massKg) * dt,
    y: vel.y + ((lift * h.tiltN - dragK * vel.y) / massKg) * dt,
    z: vel.z + ((lift - w - dragK * vel.z) / massKg) * dt,
  };
  const nextPos = { x: pos.x + nextVel.x * dt, y: pos.y + nextVel.y * dt, z: pos.z + nextVel.z * dt };
  const floorZ = ground(nextPos.x, nextPos.y) + (cmd.land ? cmd.clearM : Math.min(cmd.clearM, 12));
  if (nextPos.z < floorZ) {
    nextPos.z = Math.max(Math.min(floorZ, pos.z + 30 * dt), floorZ - 7);
    nextVel.z = Math.max(0, nextVel.z);
  }

  // The nose follows the way he flies; slow, he can point it anywhere.
  const nv = Math.hypot(nextVel.x, nextVel.y);
  const slowHdg = cmd.headingRad ?? (dist > 15 ? toGoal : h.headingRad);
  const flow = clamp((nv - 8) / 10, 0, 1);
  const wantHdg = flow > 0 ? slowHdg + wrapPi(Math.atan2(nextVel.x, nextVel.y) - slowHdg) * flow : slowHdg;
  h.headingRad = wrapPi(h.headingRad + clamp(wrapPi(wantHdg - h.headingRad) * 2, -YAW_RAD_S, YAW_RAD_S) * dt);
  const sh = Math.sin(h.headingRad);
  const ch = Math.cos(h.headingRad);
  const fwd = h.tiltE * sh + h.tiltN * ch;
  const right = h.tiltE * ch - h.tiltN * sh;
  // Diving at something he looks along his path.
  const pitch = MAST_RAD - Math.atan(fwd) + (cmd.hard && nv > 20 ? Math.atan2(nextVel.z, nv) * 0.7 : 0);
  return { pos: nextPos, vel: nextVel, q: attitudeFromEuler(h.headingRad, pitch, Math.atan(right) * Math.cos(Math.atan(fwd))), power: clamp(0.25 + 0.75 * h.power, 0, 1) };
}
