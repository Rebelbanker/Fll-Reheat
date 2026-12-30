// What the cockpit instruments show, worked out from the simulation state. Pure TypeScript with no browser or three.js
// code, so the numbers on the HUD and the displays can be tested in Node (tests/avionics.test.ts).
//
// The cockpit is a "what if" 1980s mid-life update of the TSR-2 front seat (see src/render/cockpit/): a wide-angle HUD,
// three CRT displays and a small set of standby dials. None of the readouts below is taken from a real TSR-2 manual;
// they are plausible stand-ins driven by our own flight model, marked as estimates where they invent a number
// (engine temperatures, nozzle and oil readings).

import {
  DEG, applyTfrRadarShadow, bodyAxes, clamp, overspeedWarning, tfrEffectiveRangeM,
  type AircraftSpec, type EngineState, type Quat, type SimState, type Vec3,
} from '../sim';

export const KT = 0.514444;
export const FT = 0.3048;
export const NM = 1852;

/** Height of the centre of gravity above the ground when the aircraft stands on its wheels (m). The radar altimeter reads zero there. */
export const CG_HEIGHT_ON_WHEELS_M = 11 * FT;

/** A direction in the aircraft's own axes: forward, right, down (unit length not required). */
export interface BodyDir {
  f: number;
  r: number;
  d: number;
}

/** A world direction (east, north, up) expressed in body axes. */
export function toBody(q: Quat, v: Vec3): BodyDir {
  const b = bodyAxes(q);
  return {
    f: v.x * b.f.x + v.y * b.f.y + v.z * b.f.z,
    r: v.x * b.r.x + v.y * b.r.y + v.z * b.r.z,
    d: v.x * b.d.x + v.y * b.d.y + v.z * b.d.z,
  };
}

/**
 * Where a direction lands on a flat screen square to the boresight, one unit in front of the eye: x to the right and y up.
 * This is how a head-up display draws: the symbol at (x, y) on a plane at distance D sits at D times these numbers.
 * Returns null for directions at or behind the eye's sideways plane.
 */
export function tangentPoint(dir: BodyDir): { x: number; y: number } | null {
  if (dir.f <= 1e-6) return null;
  return { x: dir.r / dir.f, y: -dir.d / dir.f };
}

/** Where a point in the world (sim axes) lands on the head-up display's tangent plane, or null if it is behind the pilot. */
export function pointOnHud(s: SimState, p: Vec3): { x: number; y: number } | null {
  return tangentPoint(toBody(s.q, { x: p.x - s.pos.x, y: p.y - s.pos.y, z: p.z - s.pos.z }));
}

/** World direction for a compass heading (radians clockwise from grid north) and an elevation above the horizon (radians). */
export function worldDirection(heading: number, elevation: number): Vec3 {
  const c = Math.cos(elevation);
  return { x: Math.sin(heading) * c, y: Math.cos(heading) * c, z: Math.sin(elevation) };
}

/**
 * The flight path marker: where the aircraft is actually going (its velocity over the ground), as a tangent-plane point.
 * Below about 30 knots the direction of travel means little (and on the ground it can point anywhere), so it is "caged"
 * to the boresight and `valid` is false.
 */
export function flightPathMarker(s: SimState): { x: number; y: number; valid: boolean } {
  const v = s.vel;
  const speed = Math.hypot(v.x, v.y, v.z);
  if (speed < 30 * KT) return { x: 0, y: 0, valid: false };
  const p = tangentPoint(toBody(s.q, v));
  return p ? { ...p, valid: true } : { x: 0, y: 0, valid: false };
}

/** Track over the ground (radians clockwise from grid north). Falls back to the heading when the aircraft is nearly still. */
export function groundTrack(s: SimState): number {
  const v = s.vel;
  if (Math.hypot(v.x, v.y) < 5) return s.data.heading;
  const t = Math.atan2(v.x, v.y);
  return t < 0 ? t + 2 * Math.PI : t;
}

/**
 * One rung of the HUD pitch ladder: the line of constant elevation `elevation` (radians), drawn around compass bearing
 * `centre` (radians) and reaching `halfWidth` (tangent units at the horizon) either side. Returns the centre and the two
 * ends as tangent-plane points, or null if the rung is behind the pilot.
 */
export function ladderRung(q: Quat, elevation: number, centre: number, halfWidth: number): { c: { x: number; y: number }; a: { x: number; y: number }; b: { x: number; y: number } } | null {
  const dir = worldDirection(centre, elevation);
  // Horizontal, 90 degrees clockwise from the centre bearing: the direction the rung runs in.
  const right: Vec3 = { x: Math.cos(centre), y: -Math.sin(centre), z: 0 };
  const k = halfWidth * Math.cos(elevation);
  const c = tangentPoint(toBody(q, dir));
  const a = tangentPoint(toBody(q, { x: dir.x - right.x * k, y: dir.y - right.y * k, z: dir.z }));
  const b = tangentPoint(toBody(q, { x: dir.x + right.x * k, y: dir.y + right.y * k, z: dir.z }));
  if (!c || !a || !b) return null;
  return { c, a, b };
}

/** Radar altitude in feet: height of the wheels above the ground, never below zero. */
export function radarAltitudeFt(s: SimState): number {
  return Math.max(0, (s.data.altitudeAgl - CG_HEIGHT_ON_WHEELS_M) / FT);
}

/** Bearing (radians clockwise from grid north, 0 to 2 pi) and distance (m) from one map point to another. */
export function bearingTo(from: { x: number; y: number }, to: { x: number; y: number }): { bearing: number; rangeM: number } {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  let b = Math.atan2(dx, dy);
  if (b < 0) b += 2 * Math.PI;
  return { bearing: b, rangeM: Math.hypot(dx, dy) };
}

/** Angle from heading a to heading b, -pi to pi (positive = b is to the right). */
export function headingDelta(a: number, b: number): number {
  let d = (b - a) % (2 * Math.PI);
  if (d > Math.PI) d -= 2 * Math.PI;
  if (d < -Math.PI) d += 2 * Math.PI;
  return d;
}

/** Compass text for a heading in radians: "005", "270". */
export const compass3 = (rad: number): string => String(Math.round(((rad / DEG) % 360 + 360) % 360) % 360 || 360).padStart(3, '0');

export interface EngineReadout {
  /** Spool speed as the gauge shows it, per cent. Idle about 55, full 100. */
  rpmPct: number;
  /** Jet pipe temperature, degrees C (estimated: idle about 380, full dry about 680, reheat about 740). */
  jptC: number;
  /** Fuel flow, kg per minute. */
  ffKgMin: number;
  /** Nozzle opening, per cent (estimated: about 10-25 dry, opening to 100 with full reheat). */
  nozPct: number;
  /** Oil pressure, psi (estimated). */
  oilPsi: number;
  reheat: boolean;
}

/** The engine numbers for one engine. The flight model has spool speed, reheat and fuel flow; the rest is made to look right. */
export function engineReadout(e: EngineState): EngineReadout {
  const spool = clamp((e.n - 0.3) / 0.7, 0, 1.05);
  return {
    rpmPct: clamp(55 + 45 * spool, 0, 104),
    jptC: 380 + 300 * spool + 60 * e.reheat,
    ffKgMin: e.fuelFlowKgS * 60,
    nozPct: e.reheat > 0.02 ? 30 + 70 * e.reheat : 25 - 15 * spool,
    oilPsi: 22 + 30 * spool,
    reheat: e.reheat > 0.05,
  };
}

/** Minutes of flying left at the present total fuel flow (null when the engines are barely burning anything). */
export function enduranceMin(s: SimState): number | null {
  const flow = s.engines.reduce((sum, e) => sum + e.fuelFlowKgS, 0);
  return flow > 0.05 ? s.fuelKg / flow / 60 : null;
}

export type LightLevel = 'warning' | 'caution' | 'advisory';

export interface Light {
  id: string;
  label: string;
  level: LightLevel;
  on: boolean;
}

/** Below this the FUEL LOW caution comes on (kg; a guess at about ten minutes at low level). */
export const FUEL_LOW_KG = 1500;
/** Below this the BINGO advisory comes on (kg; time to head home). */
export const BINGO_KG = 3000;

/** Ground-collision warning: true when the aircraft will hit the ground within a few seconds unless the pilot pulls. */
export function pullUp(s: SimState): boolean {
  const d = s.data;
  if (d.weightOnWheels || s.crashed) return false;
  const landing = s.gearPos > 0.5 && d.cas < 200 * KT;
  if (landing) return false;
  const sink = -d.verticalSpeed;
  return d.altitudeAgl < 1500 * FT && sink > 5 && d.altitudeAgl / sink < 5;
}

/** Gear warning: the wheels are up (or moving) close to the ground at landing speed. */
export function gearWarning(s: SimState): boolean {
  const d = s.data;
  return !d.weightOnWheels && s.gearPos < 0.99 && d.altitudeAgl < 300 && d.cas < 130 && d.verticalSpeed < 1;
}

/** Stall warning: angle of attack within 15 per cent of the stall, in the air. */
export function stallWarning(s: SimState, spec: AircraftSpec): boolean {
  return !s.data.weightOnWheels && s.data.alpha / DEG > spec.aero.alphaStallDeg * 0.85;
}

/** Spinning, or about to: let go of the stick, then pull out of the dive. */
export function spinWarning(s: SimState): boolean {
  return Math.abs(s.departure.spin) > 0.25;
}

/** Too slow: with the stability assist holding the nose down short of the stall, this much angle of attack at about 1 g means she is running out of lift. */
export function slowWarning(s: SimState, spec: AircraftSpec): boolean {
  const d = s.data;
  return s.lastInput.assist && !d.weightOnWheels && d.nz < 1.5 && d.cas < 230 * KT && d.alpha / DEG > spec.assist.alphaLimitDeg - 4.5;
}

const NO_FAULTS: ReadonlySet<string> = new Set();

/**
 * The 24 lamps of the caution and warning panel, always in the same order (four across, six down). `faults` is what battle damage has broken
 * (app/flightSystems.ts). Lamps for things that never fail in this game (the canopy, oxygen, cabin air) are there and stay dark.
 */
export function cautionLights(s: SimState, spec: AircraftSpec, faults: ReadonlySet<string> = NO_FAULTS): Light[] {
  const d = s.data;
  const input = s.lastInput;
  const L = (id: string, label: string, level: LightLevel, on: boolean): Light => ({ id, label, level, on });
  return [
    L('gen_l', 'L GEN', 'caution', s.engines[0] ? s.engines[0].n < 0.2 : false),
    L('gen_r', 'R GEN', 'caution', s.engines[1] ? s.engines[1].n < 0.2 : false),
    L('hyd_1', 'HYD 1', 'caution', faults.has('hyd_1')),
    L('hyd_2', 'HYD 2', 'caution', faults.has('hyd_2')),
    L('eng_l', 'L ENGINE', 'caution', faults.has('eng_l')),
    L('eng_r', 'R ENGINE', 'caution', faults.has('eng_r')),
    L('fuel_low', 'FUEL LOW', 'caution', s.fuelKg < FUEL_LOW_KG),
    L('bingo', 'BINGO', 'caution', s.fuelKg < BINGO_KG),
    L('reheat_l', 'L REHEAT', 'advisory', (s.engines[0]?.reheat ?? 0) > 0.05),
    L('reheat_r', 'R REHEAT', 'advisory', (s.engines[1]?.reheat ?? 0) > 0.05),
    L('overspeed', 'OVERSPEED', 'warning', overspeedWarning(s, spec)),
    L('stall', 'STALL', 'warning', stallWarning(s, spec)),
    L('gear', 'GEAR', 'warning', (s.gearPos < 0.99 && faults.has('gear_jam') && d.cas < 230 * KT) || (s.gearPos > 0.01 && s.gearPos < 0.99) || gearWarning(s)),
    L('flaps', 'FLAPS', 'caution', s.flapPos > 0.05 && d.cas > 230 * KT),
    L('brakes', 'BRAKES', 'caution', !input.parkingBrake && input.brake > 0.1),
    L('park_brk', 'PARK BRK', 'caution', input.parkingBrake),
    L('afcs', 'AFCS OFF', 'caution', !input.assist),
    L('nws', 'NWS', 'advisory', d.weightOnWheels && d.groundSpeed < 40),
    L('canopy', 'CANOPY', 'warning', false),
    L('oxy', 'OXY', 'caution', false),
    L('pull_up', 'PULL UP', 'warning', pullUp(s)),
    L('display', 'DISPLAY', 'caution', faults.has('display')),
    L('ice', 'ICE', 'caution', d.icingSeverity > 0.08),
    L('leak', 'FUEL LEAK', 'caution', faults.has('leak')),
  ];
}

/**
 * The ground profile straight ahead along the track, for the terrain-following radar display: `n` heights (m above sea
 * level) at even steps out to `rangeM`, starting one step ahead of the aircraft.
 */
export function terrainProfile(groundAt: (x: number, y: number) => number, s: SimState, rangeM: number, n: number): Float32Array {
  const track = groundTrack(s);
  const sx = Math.sin(track);
  const sy = Math.cos(track);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const dist = ((i + 1) / n) * rangeM;
    out[i] = Math.max(0, groundAt(s.pos.x + sx * dist, s.pos.y + sy * dist));
  }
  return out;
}

/**
 * Ku-band TFR terrain profile with line-of-sight radar shadow masking behind ridge crests
 * and heavy-rain look-ahead range attenuation (`effectiveRangeM`).
 */
export function tfrRadarProfile(
  groundAt: (x: number, y: number) => number,
  s: SimState,
  maxRangeM: number,
  n: number,
  precip = 0,
): { raw: Float32Array; masked: Float32Array; shadowed: Uint8Array; effectiveRangeM: number } {
  const raw = terrainProfile(groundAt, s, maxRangeM, n);
  const masked = new Float32Array(n);
  const shadowed = new Uint8Array(n);
  const effectiveRangeM = Math.min(maxRangeM, tfrEffectiveRangeM(Math.max(s.data.tas, 150), precip));
  const visCount = Math.max(1, Math.min(n, Math.round((effectiveRangeM / maxRangeM) * n)));
  const dists = new Float32Array(visCount);
  for (let i = 0; i < visCount; i++) dists[i] = ((i + 1) / n) * maxRangeM;
  applyTfrRadarShadow(s.pos.z, dists, raw.subarray(0, visCount), masked.subarray(0, visCount), shadowed.subarray(0, visCount));
  for (let i = visCount; i < n; i++) {
    masked[i] = masked[visCount - 1]!;
    shadowed[i] = 1;
  }
  return { raw, masked, shadowed, effectiveRangeM };
}

/**
 * The terrain-following "ski-toe": the climb the aircraft would need to clear each point of the profile by `clearanceM`,
 * as a flight path angle (radians). The largest one is the pull-up the TFR would command.
 */
export function tfrDemand(profile: Float32Array, rangeM: number, altitudeMslM: number, clearanceM: number): number {
  let worst = -Math.PI / 2;
  const n = profile.length;
  for (let i = 0; i < n; i++) {
    const dist = ((i + 1) / n) * rangeM;
    const need = Math.atan2(profile[i]! + clearanceM - altitudeMslM, dist);
    if (need > worst) worst = need;
  }
  return worst;
}

/**
 * Heights for the moving map: an n by n grid, north up, centred on (cx, cy), `half` metres from the centre to the edge.
 * Row 0 is the north edge. Sea and voids read as zero.
 */
export function mapHeights(groundAt: (x: number, y: number) => number, cx: number, cy: number, half: number, n: number, out = new Float32Array(n * n), rowStart = 0, rowEnd = n): Float32Array {
  const step = (2 * half) / n;
  for (let j = rowStart; j < rowEnd; j++) {
    const y = cy + half - (j + 0.5) * step;
    for (let i = 0; i < n; i++) {
      const x = cx - half + (i + 0.5) * step;
      out[j * n + i] = Math.max(0, groundAt(x, y));
    }
  }
  return out;
}
